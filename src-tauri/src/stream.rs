//! Hands files to the window, piece by piece.
//!
//! Tauri can serve files by itself, but it never sends more than 1 MB at a time. A single frame
//! of 4K ProRes is bigger than that, and the player then stays black.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use tauri::http::{header, Response, StatusCode};

/// Larger than one frame of the heaviest video, small enough to keep in memory.
const LARGEST_PIECE: u64 = 32 * 1024 * 1024;

/// Answers one request for a file. `range` is its `Range` header, such as `bytes=0-1023`. Players
/// always send one. Everything else wants the whole file.
pub fn answer(path: &Path, range: Option<&str>) -> io::Result<Response<Vec<u8>>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut body = Vec::new();
    let mut response = plain(StatusCode::OK);
    if let Some(range) = range {
        let Some((start, size)) = piece(range, len) else {
            return Ok(plain(StatusCode::RANGE_NOT_SATISFIABLE));
        };
        body.reserve_exact(size as usize);
        file.seek(SeekFrom::Start(start))?;
        file.take(size).read_to_end(&mut body)?;
        *response.status_mut() = StatusCode::PARTIAL_CONTENT;
        let last = start + (body.len() as u64).saturating_sub(1);
        response.headers_mut().insert(header::CONTENT_RANGE, format!("bytes {start}-{last}/{len}").parse().unwrap());
    } else {
        file.read_to_end(&mut body)?;
    }
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, kind(path).parse().unwrap());
    headers.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    headers.insert(header::CONTENT_LENGTH, body.len().into());
    *response.body_mut() = body;
    Ok(response)
}

pub fn plain(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
}

/// The type of a file, as browsers want to hear it. A script or a style with the wrong one is ignored.
pub fn kind(path: &Path) -> &'static str {
    match path.extension().unwrap_or_default().to_string_lossy().to_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "lottie" => "application/json",
        "md" | "txt" | "glsl" | "vert" | "frag" | "obj" | "mtl" | "srt" => "text/plain; charset=utf-8",
        "vtt" => "text/vtt",
        "xml" => "text/xml",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "tif" | "tiff" => "image/tiff",
        "bmp" => "image/bmp",
        "mov" => "video/quicktime",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" => "audio/wav",
        "aif" | "aiff" => "audio/aiff",
        "caf" => "audio/x-caf",
        "ogg" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "ttc" => "font/collection",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        _ => "application/octet-stream",
    }
}

/// Where the requested piece starts and how long it is.
fn piece(range: &str, len: u64) -> Option<(u64, u64)> {
    let (start, end) = range.strip_prefix("bytes=")?.split_once('-')?;
    let start: u64 = start.parse().ok()?;
    let end = end.parse().unwrap_or(u64::MAX).min(len.checked_sub(1)?);
    (start <= end).then(|| (start, (end - start + 1).min(LARGEST_PIECE)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces() {
        assert_eq!(piece("bytes=0-1", 1000), Some((0, 2)));
        assert_eq!(piece("bytes=900-", 1000), Some((900, 100)));
        assert_eq!(piece("bytes=900-5000", 1000), Some((900, 100)));
        assert_eq!(piece("bytes=0-", u64::MAX), Some((0, LARGEST_PIECE)));
        for nonsense in ["bytes=1000-", "bytes=5-2", "bytes=-5", "bytes=a-b", "0-5", ""] {
            assert_eq!(piece(nonsense, 1000), None, "{nonsense}");
        }
        assert_eq!(piece("bytes=0-", 0), None);
    }

    #[test]
    fn whole_files_and_parts_of_them() {
        let file = std::env::temp_dir().join(format!("overshoot-stream-{}.PNG", std::process::id()));
        std::fs::write(&file, "0123456789").unwrap();
        let whole = answer(&file, None).unwrap();
        assert_eq!((whole.status(), whole.body().as_slice()), (StatusCode::OK, &b"0123456789"[..]));
        assert_eq!(whole.headers()[header::CONTENT_TYPE], "image/png");
        let part = answer(&file, Some("bytes=2-4")).unwrap();
        assert_eq!((part.status(), part.body().as_slice()), (StatusCode::PARTIAL_CONTENT, &b"234"[..]));
        assert_eq!(part.headers()[header::CONTENT_RANGE], "bytes 2-4/10");
        std::fs::remove_file(file).unwrap();
    }
}
