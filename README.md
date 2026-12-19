<div align="center">
  <img src="icons/icon128.png" width="88" height="88" alt="StarFolder Logo" />
  <h1>GitHub 真·文件夹收藏夹 (StarFolder)</h1>
  <p><b>把 GitHub Stars 改造成像电脑一样的「真·多级文件夹」：拖入即剪切转移，外面自动消失清零！</b></p>

  <p>
    <img src="https://img.shields.io/badge/Manifest-V3-2ea043?style=flat-square" alt="Manifest V3" />
    <img src="https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge%20%7C%20Brave-0969da?style=flat-square" alt="Browsers" />
    <img src="https://img.shields.io/badge/Privacy-100%25%20Local%20%26%20Private%20Gist-8957e5?style=flat-square" alt="Privacy" />
    <img src="https://img.shields.io/badge/Co--built%20with-Google%20Gemini-4285F4?style=flat-square" alt="Co-built with Gemini" />
    <img src="https://img.shields.io/badge/License-MIT-d29922?style=flat-square" alt="MIT License" />
  </p>

  <p><b>简体中文</b> · <a href="./README_EN.md">English</a></p>
</div>

---

<!-- 💡 小提示：以后如果你想在项目主页放演示截图或 GIF 动图，只需把图片传到仓库里，然后把下面这行注释删掉并替换文件名即可：
![演示截图](./demo.gif)
-->

## 💡 为什么要做这个插件？

很多人在 GitHub 上攒了几百上千个 Star 后都会崩溃：**GitHub 官方自带的 `Lists` 根本不是真正的文件夹，而只是“贴标签”**——就算你辛辛苦苦建了列表把项目加进去，外面的 `Stars` 主列表里依然把所有项目全盘堆在那里，既不能用鼠标直接拖拽，也不知道哪些是刚收藏还没整理的新项目，而且最多只能建 32 个单层列表。

**StarFolder** 的理念非常简单直接：**让 GitHub 收藏夹回归「电脑资源管理器」的直觉！**
- 外面的 **「📥 未归档大厅（根目录）」只放还没整理的收藏**；
- 鼠标按住项目**往文件夹里一拖 → 瞬间剪切移入，外面大厅里立刻消失**，让你轻松实现清爽的“外部清零（Inbox Zero）”！

---

## ✨ 核心对比与功能亮点

| 体验维度 | GitHub 官方原生 `Lists` | 📁 本插件 `StarFolder` |
| :--- | :--- | :--- |
| **归档逻辑** | ❌ 贴标签模式，加进列表后外面依然重复堆满 | ✅ **真·剪切移动**，拖进文件夹后外部立即消失 |
| **操作方式** | ❌ 只能逐个点击下拉菜单勾选 | ✅ **鼠标直接拖拽归档** + **`Shift / 勾选` 多选批量拖拽** |
| **目录层级** | ❌ 仅支持 1 层列表，且限制最多 32 个 | ✅ **无限多级嵌套子文件夹**（支持文件夹拖入文件夹，无数量上限） |
| **记忆辅助** | ❌ 纯英文仓库名，过两个月完全想不起是干嘛的 | ✅ 支持添加醒目 **「🏷 中文别名」胶囊 + 详细用途备注**，随时按中文秒搜 |
| **跨页痛点** | ❌ 每页只显示 30 个，翻页整理极其痛苦 | ✅ 自动后台拉取账号下**全部跨页历史 Star**（免填 Token 也支持网页直连同步） |
| **界面融合** | ❌ 顶部常驻多余的空列表提示框 | ✅ 原生融合 GitHub 明亮/暗黑主题，自动隐藏原生冗余模块，支持一键宽屏 |

### 更多贴心细节
- **逛仓库时随手归档**：打开任意 GitHub 仓库详情页时，右上角 Star 按钮旁会自动出现 `📁 归入收藏文件夹` 按钮，点 Star 的当下就能选好子目录并写好中文备注。
- **浏览器工具栏跨网页秒搜**：不管你正在浏览什么网页，点击浏览器右上角的插件图标，输入中文备注关键词就能秒搜出对应的 GitHub 仓库并一键直达。
- **防误触与绝对安全**：每次拖拽移动都支持右下角一键 **「↩ 撤回」**；解散任何文件夹时**绝不会取消你在 GitHub 上的 Star**，内部项目会安全退回上级目录或未归档大厅。
- **私有 Gist 云同步 & 本地 JSON 备份**：无需任何第三方服务器，所有数据保存在你的本地浏览器中；可随时导出 `.json` 文件，或填入个人 Token 一键加密同步到你自己的 **GitHub 私有 Gist**，多台电脑无缝衔接。

---

## 🚀 安装方法（Chrome / Edge 仅需 3 步）

1. 下载本项目代码（点击右上角绿色的 **`<> Code`** -> **`Download ZIP`** 并解压到本地任意固定位置，或直接 `git clone` 本仓库）。
2. 打开浏览器扩展管理页面：
   - **Edge 浏览器**地址栏输入：`edge://extensions`
   - **Chrome 浏览器**地址栏输入：`chrome://extensions`
3. 打开页面角落的 **「开发人员模式（Developer mode）」** 开关，点击 **「加载解压缩的扩展（Load unpacked）」**，选中解压出来的本项目文件夹即可！

安装完成后，直接访问你的 GitHub 收藏主页（`https://github.com/你的用户名?tab=stars` 或 `https://github.com/stars`），页面即会自动升级为真·文件夹管理器。

---

## 🔒 隐私与安全说明

- **零第三方后台**：本插件为纯前端开源扩展（Manifest V3），**不包含任何第三方服务器、不收集任何个人数据与遥测信息**。
- **Token 仅直连官方**：如果你开启可选的「私有 Gist 云同步」，你填写的 GitHub Personal Access Token 仅保存在你本地浏览器的 `chrome.storage.local` 中，且仅用于直接请求 `https://api.github.com`。

---

## 👨‍💻 作者与致谢 (Authors)

- **Author / 联合创作**：**[ahgfduh](https://github.com/ahgfduh) & Google Gemini**
- 本项目由 **[ahgfduh](https://github.com/ahgfduh)** 提出核心创意、交互设计与实机测试打磨，并与 **Google Gemini** 结对开发完成。

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源，欢迎自由使用、Fork、提 Issue 或提交 PR 一起完善！如果这个小工具拯救了你杂乱的 GitHub 收藏夹，欢迎点一颗 **★ Star** 支持一下！
