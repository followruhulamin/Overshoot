//! The files Overshoot writes: autosaved comments, and the review folder next to the video.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Comments on one video. Saved on every change, so closing the app never loses work.
#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
pub struct Draft {
    pub video: PathBuf,
    /// Tells a new render from the one the comments were written on.
    pub stamp: Stamp,
    /// The review folder these comments were last saved to.
    pub folder: Option<PathBuf>,
    pub comments: Value,
}

#[derive(Serialize, Deserialize, Default, Clone, Copy, Debug, PartialEq)]
pub struct Stamp {
    size: u64,
    modified: u64,
}

impl Stamp {
    pub fn of(video: &Path) -> io::Result<Self> {
        let info = fs::metadata(video)?;
        let modified = info.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default();
        Ok(Self { size: info.len(), modified: modified.as_secs() })
    }
}

/// One file per video. The name keeps the video's name so a person can find it, plus a
/// number made from the full path because two folders can hold the same file name.
pub fn draft_path(drafts: &Path, video: &Path) -> PathBuf {
    let hash = video
        .to_string_lossy()
        .bytes()
        .fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3));
    let name: String = stem(video).chars().take(80).collect();
    drafts.join(format!("{name}-{hash:016x}.json"))
}

pub fn load_draft(path: &Path) -> Option<Draft> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Written to a second file first, so a crash halfway cannot leave a broken draft.
pub fn save_draft(path: &Path, draft: &Draft) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let half = path.with_extension("tmp");
    fs::write(&half, serde_json::to_vec_pretty(draft)?)?;
    fs::rename(half, path)
}

/// A review being saved. Everything goes to a hidden folder first and moves into place in
/// one go at the end, so a failed save leaves the previous review as it was.
#[derive(Debug)]
pub struct Saving {
    pub folder: PathBuf,
    staging: PathBuf,
}

impl Saving {
    /// `mine` is the folder this same review was saved to before. Only that one is ever
    /// updated. Any other folder with the name stays untouched and the next number is used.
    pub fn begin(video: &Path, parent: &Path, mine: Option<&Path>) -> io::Result<Self> {
        let base = format!("{}_review", stem(video));
        let folder = (1..)
            .map(|n| parent.join(if n == 1 { base.clone() } else { format!("{base}-{n}") }))
            .find(|folder| mine == Some(folder.as_path()) || !folder.exists())
            .expect("there is always a next number");
        let staging = parent.join(format!(".{base}.saving"));
        if staging.exists() {
            fs::remove_dir_all(&staging)?;
        }
        fs::create_dir(&staging)?;
        Ok(Self { folder, staging })
    }

    pub fn add_picture(&self, name: &str, png: &[u8]) -> io::Result<()> {
        if !is_picture(name) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a review picture"));
        }
        fs::write(self.staging.join(name), png)
    }

    pub fn finish(&self, markdown: &str) -> io::Result<()> {
        fs::write(self.staging.join("review.md"), markdown)?;
        if self.folder.exists() {
            // Take out only what Overshoot wrote. The agent may have left files of its own.
            for old in files_in(&self.folder)? {
                if is_ours(&old) {
                    fs::remove_file(old)?;
                }
            }
            for new in files_in(&self.staging)? {
                fs::rename(&new, self.folder.join(new.file_name().unwrap_or_default()))?;
            }
            fs::remove_dir(&self.staging)?;
        } else {
            fs::rename(&self.staging, &self.folder)?;
        }
        Ok(())
    }

    pub fn cancel(self) {
        let _ = fs::remove_dir_all(self.staging);
    }
}

fn stem(video: &Path) -> String {
    video.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

fn files_in(folder: &Path) -> io::Result<Vec<PathBuf>> {
    fs::read_dir(folder)?.map(|entry| Ok(entry?.path())).collect()
}

fn is_ours(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name == "review.md" || is_picture(&name)
}

/// `01-full.png`, `01-close.png` or `01-frames.png`.
fn is_picture(name: &str) -> bool {
    let Some((number, kind)) = name.split_once('-') else { return false };
    number.len() >= 2
        && number.bytes().all(|byte| byte.is_ascii_digit())
        && matches!(kind, "full.png" | "close.png" | "frames.png")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A fresh folder with an empty `clip.mp4` in it, removed again at the end of the test.
    struct Room(PathBuf);

    impl Room {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("overshoot-test-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            fs::write(path.join("clip.mp4"), "").unwrap();
            Self(path)
        }
        fn video(&self) -> PathBuf {
            self.0.join("clip.mp4")
        }
        fn save(&self, mine: Option<&Path>, pictures: &[&str], markdown: &str) -> PathBuf {
            let saving = Saving::begin(&self.video(), &self.0, mine).unwrap();
            for name in pictures {
                saving.add_picture(name, b"png").unwrap();
            }
            saving.finish(markdown).unwrap();
            saving.folder
        }
        fn list(&self, folder: &Path) -> Vec<String> {
            let mut names: Vec<_> =
                files_in(folder).unwrap().iter().map(|f| f.file_name().unwrap().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        }
    }

    impl Drop for Room {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn first_save_makes_a_folder_next_to_the_video() {
        let room = Room::new("first");
        let folder = room.save(None, &["01-full.png", "01-close.png"], "hello");
        assert_eq!(folder, room.0.join("clip_review"));
        assert_eq!(room.list(&folder), ["01-close.png", "01-full.png", "review.md"]);
        assert_eq!(room.list(&room.0), ["clip.mp4", "clip_review"], "nothing is left behind");
    }

    #[test]
    fn saving_again_updates_its_own_folder_and_keeps_other_files() {
        let room = Room::new("again");
        let folder = room.save(None, &["01-full.png", "02-full.png"], "two");
        fs::write(folder.join("agent-notes.txt"), "mine").unwrap();
        let again = room.save(Some(&folder), &["01-full.png"], "one");
        assert_eq!(again, folder);
        assert_eq!(room.list(&folder), ["01-full.png", "agent-notes.txt", "review.md"]);
        assert_eq!(fs::read_to_string(folder.join("review.md")).unwrap(), "one");
    }

    #[test]
    fn another_review_is_never_overwritten() {
        let room = Room::new("other");
        let first = room.save(None, &[], "round one");
        let second = room.save(None, &[], "round two");
        assert_eq!(second, room.0.join("clip_review-2"));
        assert_eq!(fs::read_to_string(first.join("review.md")).unwrap(), "round one");
    }

    #[test]
    fn a_cancelled_save_leaves_the_old_review_alone() {
        let room = Room::new("cancel");
        let folder = room.save(None, &["01-full.png"], "good");
        let saving = Saving::begin(&room.video(), &room.0, Some(&folder)).unwrap();
        saving.add_picture("01-close.png", b"png").unwrap();
        saving.cancel();
        assert_eq!(room.list(&folder), ["01-full.png", "review.md"]);
        assert_eq!(room.list(&room.0), ["clip.mp4", "clip_review"]);
    }

    #[test]
    fn pictures_can_only_have_review_names() {
        for good in ["01-full.png", "12-close.png", "103-frames.png"] {
            assert!(is_picture(good), "{good}");
        }
        for bad in ["1-full.png", "01-full.jpg", "../01-full.png", "01-../../x.png", "review.md", "aa-full.png", "-full.png"] {
            assert!(!is_picture(bad), "{bad}");
        }
    }

    #[test]
    fn drafts_survive_a_round_trip_and_do_not_mix() {
        let room = Room::new("draft");
        let path = draft_path(&room.0, &room.video());
        assert_ne!(path, draft_path(&room.0, Path::new("/elsewhere/clip.mp4")));
        let draft = Draft {
            video: room.video(),
            stamp: Stamp::of(&room.video()).unwrap(),
            folder: Some(room.0.join("clip_review")),
            comments: json!([{ "text": "Logo – zu klein 🙂" }]),
        };
        save_draft(&path, &draft).unwrap();
        assert_eq!(load_draft(&path), Some(draft));
        assert_eq!(load_draft(&room.0.join("missing.json")), None);
    }
}
