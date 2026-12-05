//! 内嵌前端资源。`../public/` 整个目录在 release 构建里被打进 exe，
//! 运行时不依赖任何外部文件夹。

use rust_embed::Embed;

#[derive(Embed)]
#[folder = "../public/"]
pub struct PublicAssets;

pub fn get(path: &str) -> Option<rust_embed::EmbeddedFile> {
    PublicAssets::get(path)
}

pub fn contains(path: &str) -> bool {
    PublicAssets::get(path).is_some()
}

/// 启动时自检用：内嵌了多少个文件
pub fn count() -> usize {
    PublicAssets::iter().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_is_embedded() {
        assert!(contains("index.html"));
        assert!(contains("js/app.js"));
        assert!(contains("js/verre-panel.js"));
        assert!(contains("js/prefs.js"), "新增前端文件不会自动触发重编译：改了 public/ 要重新 build");
        assert!(contains("js/prefs-boot.js"));
        assert!(contains("js/glass-material.js"));
        assert!(contains("js/i18n.js"));
        assert!(contains("js/locales/en.js"));
        assert!(contains("js/locales/de.js"));
        assert!(contains("js/locales/fil.js"));
        assert!(contains("js/languages.js"));
        // 正文链接跳转 / 看大图（新增文件：改完要重编 exe 才会进包）
        assert!(contains("js/pdf-links.js"));
        assert!(contains("js/pdf-link-actions.js"));
        assert!(contains("js/image-viewer.js"));
        assert!(contains("vendor/pdf.min.mjs"));
        assert!(count() > 100);
    }

    /// A 线 P1：新增的 public/js/prompts/ 是目录整体内嵌的，但 rust-embed 对**新增文件**
    /// 不会自动触发重编译（build.bat 会 touch 本文件）。这里逐类抽查，防止
    /// 「public/ 里有、exe 里没有」这种只会在真机上才暴露的漏嵌。
    #[test]
    fn prompts_are_embedded() {
        for path in [
            "js/prompts/index.js",
            "js/prompts/registry.js",
            "js/prompts/compose.js",
            "js/prompts/base.js",
            "js/prompts/contracts.js",
            "js/prompts/materials.js",
            "js/prompts/memory.js",
            "js/prompts/history.js",
            "js/prompts/budget.js",
            "js/prompts/capabilities/qa.js",
            "js/prompts/capabilities/translate.js",
            "js/prompts/capabilities/teach.js",
            "js/prompts/capabilities/ops.js",
            "js/prompts/capabilities/background.js",
            // A 线 P1.5 / P2.5 新增的独立模块（同样靠 build.bat touch 才会重编）
            "js/citation-validator.js",
            "js/agent.js",
            // 会话记忆 UI：新增文件需由 desktop\\build.bat 强制触发内嵌重编译
            "js/session-memory.js",
            "js/session-memory-ui.js",
            "js/app-updates.js",
            "css/session-memory.css",
            // B 线 P1：多标签工作区
            "js/tabs.js",
            "js/folder-import.js",
            "tabs.css",
        ] {
            assert!(contains(path), "exe 缺少前端文件：{path}（重新跑 desktop\\build.bat）");
        }
    }
}
