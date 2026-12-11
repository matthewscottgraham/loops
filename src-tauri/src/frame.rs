//! Files cross the Tauri bridge as one binary frame, so their bytes aren't
//! sent as JSON number arrays (about four times the size): a 4-byte
//! big-endian length, that many bytes of JSON for the other fields, then the
//! file's bytes. An empty frame means "nothing" (a cancelled dialog).
//! The UI's side is src/files/io/frame.ts.

use serde::{de::DeserializeOwned, Serialize};

pub fn pack<T: Serialize>(meta: &T, bytes: &[u8]) -> Result<Vec<u8>, String> {
    let json = serde_json::to_vec(meta).map_err(|e| e.to_string())?;
    let len = u32::try_from(json.len()).map_err(|_| "file details too large")?;
    let mut out = Vec::with_capacity(4 + json.len() + bytes.len());
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&json);
    out.extend_from_slice(bytes);
    Ok(out)
}

/// The fields and the file's bytes from a frame.
pub fn unpack<T: DeserializeOwned>(frame: &[u8]) -> Result<(T, &[u8]), String> {
    let (len, rest) = frame.split_first_chunk::<4>().ok_or("missing file details")?;
    let len = u32::from_be_bytes(*len) as usize;
    if rest.len() < len {
        return Err("file details cut short".into());
    }
    let (json, bytes) = rest.split_at(len);
    let meta = serde_json::from_slice(json).map_err(|e| format!("bad file details: {e}"))?;
    Ok((meta, bytes))
}

/// The raw body of a command call, which must be a frame.
pub fn request_body<'a>(request: &'a tauri::ipc::Request<'_>) -> Result<&'a [u8], String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => Ok(b),
        tauri::ipc::InvokeBody::Json(_) => Err("expected the file as binary".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Serialize, Deserialize, Debug, PartialEq)]
    struct Meta {
        name: String,
    }

    /// The same frame is checked byte for byte by the UI's test (frame.test.ts).
    pub const FIXTURE: &[u8] = &[0, 0, 0, 12, b'{', b'"', b'n', b'a', b'm', b'e', b'"', b':', b'"', b'A', b'"', b'}', 1, 2, 3];

    #[test]
    fn packs_the_shared_fixture() {
        assert_eq!(pack(&Meta { name: "A".into() }, &[1, 2, 3]).unwrap(), FIXTURE);
        let (meta, bytes): (Meta, &[u8]) = unpack(FIXTURE).unwrap();
        assert_eq!(meta, Meta { name: "A".into() });
        assert_eq!(bytes, &[1, 2, 3]);
    }

    #[test]
    fn rejects_damaged_frames() {
        assert!(unpack::<Meta>(&[]).is_err());
        assert!(unpack::<Meta>(&[0, 0, 0, 50, b'{']).is_err());
        assert!(unpack::<Meta>(&[0, 0, 0, 1, b'x']).is_err());
    }
}
