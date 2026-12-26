// Run with: node scripts/test-sftpEditorPaths.mjs
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["src/features/sftp/editorPaths.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const { getSftpGitignoreTarget, getSftpEditorTarget, getSftpLocalEditorPath, getSftpUploadSelection, getSftpTransferRoot, getSftpProfileContext, getSftpRemoteRelativePath, normalizeSftpLocalPath, normalizeSftpRelativePath } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
);

const repo = "C:/work/repo";
const profile = { local_path: "public", remote_path: "/var/www" };
const expected = {
  localBase: "C:/work/repo/public",
  relativePath: "css/app.css",
  localPath: "C:/work/repo/public/css/app.css",
  remotePath: "/var/www/css/app.css",
};
assert.deepEqual(getSftpEditorTarget(repo, profile, "public/css/app.css", "local"), expected);
assert.deepEqual(getSftpEditorTarget(repo, profile, "/var/www/css/app.css", "remote"), expected);
assert.deepEqual(getSftpEditorTarget("C:\\work\\repo", profile, "PUBLIC\\css\\app.css", "local"), expected);
assert.deepEqual(getSftpEditorTarget(repo, profile, "c:/WORK/repo/public/css/app.css", "local"), expected);
assert.equal(getSftpEditorTarget(repo, profile, "public2/app.css", "local"), null);
assert.equal(getSftpEditorTarget(repo, profile, "public/../secret.txt", "local"), null);
assert.equal(getSftpEditorTarget(repo, profile, "config/app.css", "local"), null);
assert.equal(getSftpEditorTarget(repo, profile, "/var/www2/app.css", "remote"), null);
assert.equal(getSftpEditorTarget(repo, profile, "/VAR/www/app.css", "remote"), null);
assert.equal(getSftpEditorTarget(repo, profile, "/var/www/../secret.txt", "remote"), null);
assert.equal(getSftpEditorTarget(repo, profile, "/var/www", "remote"), null);
for (const local_path of [null, "", ".", "/"]) {
  const target = getSftpEditorTarget(repo, { ...profile, local_path }, "src/main.ts", "local");
  assert.equal(target.localBase, repo);
  assert.equal(target.relativePath, "src/main.ts");
}
assert.equal(getSftpEditorTarget(repo, { ...profile, local_path: "./public/" }, "public/css/app.css", "local").relativePath, "css/app.css");
assert.equal(getSftpEditorTarget(repo, { ...profile, local_path: "D:/build" }, "D:/build/js/main.js", "local").relativePath, "js/main.js");
assert.equal(getSftpEditorTarget(repo, { ...profile, local_path: "D:/" }, "D:/js/main.js", "local").localBase, "D:/");
assert.equal(getSftpEditorTarget(repo, { ...profile, local_path: "../dist" }, "../dist/js/main.js", "local").localBase, "C:/work/dist");
assert.equal(getSftpEditorTarget(repo, { ...profile, local_path: "\\\\server\\share\\site" }, "\\\\SERVER\\share\\site\\js\\main.js", "local").localBase, "//server/share/site");
assert.equal(getSftpEditorTarget("/home/user/repo", profile, "Public/css/app.css", "local"), null);
assert.equal(getSftpEditorTarget("/home/user/repo", { ...profile, local_path: "/opt/build" }, "/opt/build/main.js", "local").relativePath, "main.js");
assert.equal(getSftpEditorTarget(repo, { ...profile, remote_path: "/" }, "/css/app.css", "remote").relativePath, "css/app.css");
assert.equal(getSftpEditorTarget(repo, { ...profile, remote_path: "." }, "./css/app.css", "remote").relativePath, "css/app.css");
assert.equal(getSftpEditorTarget(repo, { ...profile, remote_path: "." }, "public/css/app.css", "local").remotePath, "./css/app.css");
assert.equal(getSftpEditorTarget(repo, { ...profile, remote_path: "." }, "../secret.txt", "remote"), null);
assert.equal(getSftpLocalEditorPath(repo, expected.localBase, expected.relativePath), "public/css/app.css");
assert.equal(getSftpLocalEditorPath("C:\\WORK\\repo", expected.localBase, expected.relativePath), "public/css/app.css");
assert.equal(getSftpLocalEditorPath(repo, "D:/build", "js/main.js"), "D:/build/js/main.js");
assert.deepEqual(getSftpUploadSelection(repo, profile, ["public/css/app.css", "public/images"]), {
  localBase: "C:/work/repo/public", relativePaths: ["css/app.css", "images"],
});
assert.equal(getSftpUploadSelection(repo, profile, ["public/app.css", "config/secret"]), null);
assert.deepEqual(getSftpUploadSelection(repo, profile, ["public"]), { localBase: "C:/work/repo/public", relativePaths: ["."] });
assert.equal(getSftpTransferRoot(repo, profile, repo), null);
assert.equal(getSftpTransferRoot(repo, profile, "c:/WORK/repo/public/"), "C:/work/repo/public");
assert.equal(getSftpTransferRoot(repo, { ...profile, local_path: "other" }, "C:/work/repo/public"), null);
assert.equal(normalizeSftpLocalPath("/home/user/repo", "/opt/build/"), "/opt/build");
assert.equal(normalizeSftpLocalPath(repo, "\\\\server\\share\\site"), "//server/share/site");
assert.equal(normalizeSftpLocalPath(repo, "D:/"), "D:/");
assert.equal(normalizeSftpLocalPath(repo, "/public"), "public");
assert.equal(normalizeSftpLocalPath(repo, "/"), null);
assert.equal(getSftpRemoteRelativePath("/var/www", "/var/www2/file"), null);
for (const path of ["../secret", "/absolute", "C:/secret", "a/../../secret"]) assert.equal(normalizeSftpRelativePath(path), null);
assert.equal(normalizeSftpRelativePath("a/../b.txt"), "b.txt");
assert.equal(normalizeSftpRelativePath("."), ".");
const scopedProfile = { ...profile, id: "one", server_id: "server", repo_id: "repo", host: "example.invalid", port: 22, username: "user" };
const context = getSftpProfileContext(scopedProfile, repo);
assert.notEqual(context, getSftpProfileContext({ ...scopedProfile, local_path: "other" }, repo));
assert.notEqual(context, getSftpProfileContext({ ...scopedProfile, remote_path: "/other" }, repo));
assert.notEqual(context, getSftpProfileContext({ ...scopedProfile, host: "other.invalid" }, repo));
assert.equal(context, getSftpProfileContext({ ...scopedProfile, local_path: "public/", remote_path: "/var/www/" }, repo));
assert.deepEqual(getSftpGitignoreTarget(repo, "C:/work/repo/public", "css/app.css"), { repoPath: repo, pattern: "public/css/app.css" });
assert.equal(getSftpGitignoreTarget(repo, "D:/build", "app.css"), null);
assert.equal(getSftpGitignoreTarget(repo, "C:/work/repo/public", "../secret"), null);
console.log("SFTP editor mapping passed: local roots, subfolders, absolute paths, UNC, remote roots and boundary checks.");
