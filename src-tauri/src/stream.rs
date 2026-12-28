//! Hands the open video to the player in the window, piece by piece.
//!
//! Tauri can serve files by itself, but it never sends more than 1 MB at a time. A single frame
//! of 4K ProRes is bigger than that, and the player then stays black.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use tauri::http::{header, Response, StatusCode};

/// Larger than one frame of the heaviest video, small enough to keep in memory.
const LARGEST_PIECE: u64 = 32 * 1024 * 1024;

/// Answers one request of the player. `range` is its `Range` header, such as `bytes=0-1023`.
pub fn answer(video: &Path, range: Option<&str>) -> io::Result<Response<Vec<u8>>> {
    let mut file = File::open(video)?;
    let len = file.metadata()?.len();
    let Some((start, size)) = piece(range.unwrap_or("bytes=0-"), len) else {
        return Ok(plain(StatusCode::RANGE_NOT_SATISFIABLE));
    };
    let mut body = Vec::with_capacity(size as usize);
    file.seek(SeekFrom::Start(start))?;
    file.take(size).read_to_end(&mut body)?;

    let quicktime = video.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("mov"));
    let mut response = plain(StatusCode::PARTIAL_CONTENT);
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, if quicktime { "video/quicktime" } else { "video/mp4" }.parse().unwrap());
    headers.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    headers.insert(header::CONTENT_LENGTH, body.len().into());
    let last = start + (body.len() as u64).saturating_sub(1);
    headers.insert(header::CONTENT_RANGE, format!("bytes {start}-{last}/{len}").parse().unwrap());
    *response.body_mut() = body;
    Ok(response)
}

pub fn plain(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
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
}
