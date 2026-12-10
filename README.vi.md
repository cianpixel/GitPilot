# GitPilot

[English](README.md) | Tiếng Việt

GitPilot là ứng dụng Git trên máy tính, giúp bạn làm việc với nhiều repository, nhánh và tài khoản trong cùng một không gian. Ứng dụng tập hợp các thao tác Git thường dùng, lịch sử commit và công cụ phát triển tại một nơi.

![GitPilot hiển thị repository, lịch sử commit, diff và terminal](docs/images/gitpilot-branches.png)

*GitPilot hiển thị repository, lịch sử commit, diff và terminal tích hợp.*

## Tính năng

- **Làm việc với repository:** Mở repository, xem thay đổi và diff, stage tệp, tạo commit, fetch, pull và push lên remote.
- **Nhánh và lịch sử:** Tìm nhánh local và remote, xem lịch sử commit, quản lý worktree và stash.
- **Nhiều tài khoản:** Quản lý danh tính Git và kết nối tài khoản GitHub hoặc GitLab.
- **GitHub Actions:** Xem workflow run, job và log, đồng thời quản lý các run từ thanh công cụ repository. Xem [hướng dẫn thiết lập](docs/github-actions.md) để biết cách cấu hình và cấp quyền.
- **Tạo commit message bằng AI:** Tạo commit message từ các thay đổi đã stage bằng nhà cung cấp AI đã cấu hình, bao gồm OpenAI, Anthropic hoặc Ollama chạy trên máy.
- **Công cụ tích hợp:** Làm việc với tệp, sử dụng terminal tích hợp và kết nối tới tệp từ xa qua SFTP.
- **Ngôn ngữ:** Sử dụng giao diện tiếng Anh hoặc tiếng Việt.

## Bắt đầu

Tải bộ cài có sẵn từ [GitHub Releases](https://github.com/cianpixel/GitPilot/releases), hoặc tự build ứng dụng theo hướng dẫn bên dưới.

### Yêu cầu

- [Node.js](https://nodejs.org/) 22.13 trở lên trong nhánh 22.x, hoặc 24 trở lên, và npm
- Bộ công cụ [Rust](https://rustup.rs/) bản ổn định
- Git
- Các thư viện theo hệ điều hành mà Tauri yêu cầu. Trên Windows, bạn cần Microsoft C++ build tools và WebView2; xem [hướng dẫn thiết lập môi trường](docs/dev-setup.md) để biết thêm chi tiết.

### Chạy từ mã nguồn

```bash
git clone https://github.com/cianpixel/GitPilot.git
cd GitPilot
npm install
npm run tauri:dev
```

Thay đổi ở frontend sẽ tự động tải lại. Sau khi thay đổi mã Rust, hãy chạy lại lệnh phát triển vì script hiện tại đã tắt theo dõi thay đổi Rust.

### Build

```bash
# Build bản phát hành
npm run tauri:build

# Build bản debug chạy trên máy, không tạo bộ cài
npm run tauri:build:fast
```

Xem [hướng dẫn thiết lập môi trường](docs/dev-setup.md) để biết thêm về thư viện theo hệ điều hành, các tùy chọn build và lệnh khác.

## Công nghệ

GitPilot sử dụng React và TypeScript cho giao diện, Tauri 2 cho ứng dụng desktop và Rust cho backend cùng các thao tác Git. Xem thêm [tài liệu kiến trúc](docs/architecture.md).

## Đóng góp

Xem [hướng dẫn đóng góp](docs/contributing.md) để biết cách phát triển và đóng góp cho dự án.

## Giấy phép

GitPilot được phát hành theo [giấy phép MIT](LICENSE). Các thư viện bên thứ ba tuân theo giấy phép tương ứng của chúng.
