use std::path::Path;

pub fn insert_existing_target(target: &Path, bytes: &[u8]) -> u64 {
    std::fs::create_dir(target).unwrap();
    std::fs::write(target.join("owned.txt"), bytes).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(target).unwrap().ino()
    }
    #[cfg(not(unix))]
    {
        0
    }
}
