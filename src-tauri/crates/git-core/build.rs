// `libgit2` (used via the bundled build of `git2` 0.19) on Windows needs
// a small set of system DLLs. libgit2-sys normally emits these via its own
// build script, but some Windows toolchains fail to link without them
// explicitly declared here.

fn main() {
    if cfg!(target_os = "windows") {
        for lib in [
            "ws2_32",
            "crypt32",
            "bcrypt",
            "advapi32",
            "ntdll",
            "secur32",
            "userenv",
            "kernel32",
            "rpcrt4",
        ] {
            println!("cargo:rustc-link-lib=dylib={}", lib);
        }
    }
}