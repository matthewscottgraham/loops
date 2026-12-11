// Files cross the Tauri bridge as one binary frame, so their bytes aren't
// sent as JSON number arrays (about four times the size): a 4-byte
// big-endian length, that many bytes of JSON for the other fields, then the
// file's bytes. An empty frame means "nothing" (a cancelled dialog).
// The Rust side is src-tauri/src/frame.rs.

export function pack(meta: unknown, bytes: Uint8Array): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + json.length + bytes.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  out.set(bytes, 4 + json.length);
  return out;
}

/** The fields and the file's bytes from a frame, or null for an empty one. */
export function unpack<T>(frame: ArrayBuffer | Uint8Array): (T & { bytes: Uint8Array }) | null {
  const data = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (data.length === 0) return null;
  if (data.length < 4) throw new Error("Missing file details");
  const len = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
  if (data.length < 4 + len) throw new Error("File details cut short");
  const meta = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + len))) as T;
  return { ...meta, bytes: data.slice(4 + len) };
}
