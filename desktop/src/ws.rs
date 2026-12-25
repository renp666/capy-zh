use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use crate::util::{base64_encode, random_bytes, sha1};

pub const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

pub const OP_CONT: u8 = 0x0;
pub const OP_TEXT: u8 = 0x1;
pub const OP_BINARY: u8 = 0x2;
pub const OP_CLOSE: u8 = 0x8;
pub const OP_PING: u8 = 0x9;
pub const OP_PONG: u8 = 0xA;

pub fn ws_accept_key(key: &str) -> String {
    let mut data = key.as_bytes().to_vec();
    data.extend_from_slice(WS_GUID.as_bytes());
    base64_encode(&sha1(&data))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub fin: bool,
    pub opcode: u8,
    pub payload: Vec<u8>,
    pub consumed: usize,
}

pub fn encode_frame(opcode: u8, payload: &[u8], mask: Option<[u8; 4]>) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 14);
    out.push(0x80 | (opcode & 0x0f));
    let mask_bit: u8 = if mask.is_some() { 0x80 } else { 0 };
    let len = payload.len();
    if len < 126 {
        out.push(mask_bit | len as u8);
    } else if len <= 0xFFFF {
        out.push(mask_bit | 126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(mask_bit | 127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    match mask {
        Some(m) => {
            out.extend_from_slice(&m);
            for (i, b) in payload.iter().enumerate() {
                out.push(b ^ m[i % 4]);
            }
        }
        None => out.extend_from_slice(payload),
    }
    out
}

pub fn try_decode_frame(buf: &[u8]) -> Result<Option<Frame>, String> {
    if buf.len() < 2 {
        return Ok(None);
    }
    let fin = buf[0] & 0x80 != 0;
    let opcode = buf[0] & 0x0f;
    let masked = buf[1] & 0x80 != 0;
    let mut len = (buf[1] & 0x7f) as usize;
    let mut off = 2;
    if len == 126 {
        if buf.len() < 4 {
            return Ok(None);
        }
        len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
        off = 4;
    } else if len == 127 {
        if buf.len() < 10 {
            return Ok(None);
        }
        let mut b = [0u8; 8];
        b.copy_from_slice(&buf[2..10]);
        let l = u64::from_be_bytes(b);
        if l > (1u64 << 30) {
            return Err("frame too large".to_string());
        }
        len = l as usize;
        off = 10;
    }
    let mask_len = if masked { 4 } else { 0 };
    if buf.len() < off + mask_len + len {
        return Ok(None);
    }
    let mut payload = buf[off + mask_len..off + mask_len + len].to_vec();
    if masked {
        let m = &buf[off..off + 4];
        for (i, b) in payload.iter_mut().enumerate() {
            *b ^= m[i % 4];
        }
    }
    Ok(Some(Frame {
        fin,
        opcode,
        payload,
        consumed: off + mask_len + len,
    }))
}

fn random_mask() -> [u8; 4] {
    let b = random_bytes(4);
    [b[0], b[1], b[2], b[3]]
}

pub struct WsClient {
    stream: TcpStream,
    buf: Vec<u8>,
    closed: bool,
    frag_opcode: Option<u8>,
    frag: Vec<u8>,
}

impl WsClient {
    pub fn connect(port: u16, path: &str, timeout: Duration) -> Result<WsClient, String> {
        let addr: SocketAddr = ([127, 0, 0, 1], port).into();
        let mut stream = TcpStream::connect_timeout(&addr, timeout).map_err(|e| format!("ws connect 127.0.0.1:{}: {}", port, e))?;
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));
        let key = base64_encode(&random_bytes(16));
        let req = format!(
            "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {}\r\nSec-WebSocket-Version: 13\r\n\r\n",
            path, port, key
        );
        stream.write_all(req.as_bytes()).map_err(|e| format!("ws handshake write: {}", e))?;
        let deadline = Instant::now() + timeout;
        let mut raw = Vec::new();
        let mut tmp = [0u8; 4096];
        let head_end = loop {
            if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos;
            }
            let now = Instant::now();
            if now >= deadline {
                return Err("ws handshake timeout".to_string());
            }
            let _ = stream.set_read_timeout(Some((deadline - now).max(Duration::from_millis(1))));
            match stream.read(&mut tmp) {
                Ok(0) => return Err("ws handshake closed by peer".to_string()),
                Ok(n) => raw.extend_from_slice(&tmp[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => {
                    return Err("ws handshake timeout".to_string())
                }
                Err(e) => return Err(format!("ws handshake read: {}", e)),
            }
        };
        let head = std::str::from_utf8(&raw[..head_end]).map_err(|_| "ws handshake: bad utf-8".to_string())?;
        let mut lines = head.split("\r\n");
        let status = lines.next().unwrap_or("");
        if !status.contains(" 101") {
            return Err(format!("ws handshake rejected: {}", status));
        }
        let expected = ws_accept_key(&key);
        let mut accept_ok = false;
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("sec-websocket-accept") {
                    accept_ok = v.trim() == expected;
                }
            }
        }
        if !accept_ok {
            return Err("ws handshake: bad Sec-WebSocket-Accept".to_string());
        }
        let leftover = raw[head_end + 4..].to_vec();
        Ok(WsClient {
            stream,
            buf: leftover,
            closed: false,
            frag_opcode: None,
            frag: Vec::new(),
        })
    }

    pub fn send_text(&mut self, text: &str) -> Result<(), String> {
        if self.closed {
            return Err("ws closed".to_string());
        }
        let frame = encode_frame(OP_TEXT, text.as_bytes(), Some(random_mask()));
        self.stream.write_all(&frame).map_err(|e| format!("ws write: {}", e))
    }

    pub fn send_pong(&mut self, payload: &[u8]) -> Result<(), String> {
        if self.closed {
            return Ok(());
        }
        let frame = encode_frame(OP_PONG, payload, Some(random_mask()));
        self.stream.write_all(&frame).map_err(|e| format!("ws write: {}", e))
    }

    pub fn send_close(&mut self) {
        if !self.closed {
            let frame = encode_frame(OP_CLOSE, &[], Some(random_mask()));
            let _ = self.stream.write_all(&frame);
            self.closed = true;
        }
    }

    /// Reads one complete text message. Returns Ok(None) when the peer closes.
    /// Returns Err("timeout") when no complete message arrived in time.
    pub fn read_message(&mut self, timeout: Duration) -> Result<Option<String>, String> {
        if self.closed && self.buf.is_empty() {
            return Ok(None);
        }
        let deadline = Instant::now() + timeout;
        loop {
            match try_decode_frame(&self.buf)? {
                Some(frame) => {
                    self.buf.drain(..frame.consumed);
                    match frame.opcode {
                        OP_CLOSE => {
                            self.send_close();
                            return Ok(None);
                        }
                        OP_PING => {
                            let _ = self.send_pong(&frame.payload);
                        }
                        OP_PONG => {}
                        OP_TEXT | OP_BINARY => {
                            if frame.fin {
                                return Ok(Some(String::from_utf8_lossy(&frame.payload).into_owned()));
                            }
                            self.frag_opcode = Some(frame.opcode);
                            self.frag = frame.payload;
                        }
                        OP_CONT => {
                            if self.frag_opcode.is_none() {
                                continue;
                            }
                            self.frag.extend_from_slice(&frame.payload);
                            if frame.fin {
                                self.frag_opcode = None;
                                let data = std::mem::take(&mut self.frag);
                                return Ok(Some(String::from_utf8_lossy(&data).into_owned()));
                            }
                        }
                        _ => {}
                    }
                }
                None => {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err("timeout".to_string());
                    }
                    let _ = self.stream.set_read_timeout(Some((deadline - now).max(Duration::from_millis(1))));
                    let mut tmp = [0u8; 16384];
                    match self.stream.read(&mut tmp) {
                        Ok(0) => {
                            self.closed = true;
                            return Ok(None);
                        }
                        Ok(n) => self.buf.extend_from_slice(&tmp[..n]),
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => {
                            return Err("timeout".to_string())
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(e) => {
                            self.closed = true;
                            return Err(format!("ws read: {}", e));
                        }
                    }
                }
            }
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_roundtrip_small_medium_large() {
        for len in [0usize, 1, 125, 126, 1000, 65535, 65536] {
            let payload: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
            let masked = encode_frame(OP_TEXT, &payload, Some([1, 2, 3, 4]));
            assert_eq!(masked[1] & 0x80, 0x80, "client frames must be masked");
            let f = try_decode_frame(&masked).unwrap().unwrap();
            assert!(f.fin);
            assert_eq!(f.opcode, OP_TEXT);
            assert_eq!(f.payload, payload);
            assert_eq!(f.consumed, masked.len());

            let plain = encode_frame(OP_TEXT, &payload, None);
            assert_eq!(plain[1] & 0x80, 0);
            let f2 = try_decode_frame(&plain).unwrap().unwrap();
            assert_eq!(f2.payload, payload);
        }
    }

    #[test]
    fn partial_frame_returns_none() {
        let frame = encode_frame(OP_TEXT, b"hello world", Some([9, 8, 7, 6]));
        for cut in 0..frame.len() {
            assert!(try_decode_frame(&frame[..cut]).unwrap().is_none(), "cut {}", cut);
        }
        assert!(try_decode_frame(&frame).unwrap().is_some());
    }

    #[test]
    fn decodes_two_frames_in_one_buffer() {
        let mut buf = encode_frame(OP_TEXT, b"one", Some([1, 1, 1, 1]));
        buf.extend_from_slice(&encode_frame(OP_TEXT, b"two", None));
        let f1 = try_decode_frame(&buf).unwrap().unwrap();
        assert_eq!(f1.payload, b"one");
        let f2 = try_decode_frame(&buf[f1.consumed..]).unwrap().unwrap();
        assert_eq!(f2.payload, b"two");
        assert_eq!(f1.consumed + f2.consumed, buf.len());
    }

    #[test]
    fn rejects_oversized_frame() {
        let mut buf = vec![0x81, 127];
        buf.extend_from_slice(&(2u64 << 30).to_be_bytes());
        assert!(try_decode_frame(&buf).is_err());
    }
}
