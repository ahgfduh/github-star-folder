<div align="center">
  <img src="icons/icon128.png" width="88" height="88" alt="StarFolder Logo" />
  <h1>GitHub 真·文件夹收藏夹 (StarFolder)</h1>
  <p><b>把 GitHub Stars 改造成像电脑一样的「真·多级文件夹」：拖入即剪切转移，外面自动消失清零！</b></p>

  <p><b>简体中文</b> · <a href="./README_EN.md">English</a></p>
</div>

---

## 这是什么

我的 GitHub Star 攒到四百多之后，官方的 `Lists` 就彻底不够用了：它本质上是贴标签，加进列表之后，外面的 Stars 主列表里还是全堆着，既不能拖拽整理，也看不出哪些是刚收藏还没归类的，列表还最多只能建 32 个单层的。

StarFolder 做的事情很简单：**让 GitHub 收藏夹用起来像电脑的资源管理器**。

- 「未归档大厅」根目录只放还没整理的收藏；
- 把项目往文件夹里一拖，就是剪切移入，外面立刻消失；
- 文件夹里还能再放文件夹，层级不限。

装好之后访问 `https://github.com/stars`（或你自己的 `?tab=stars` 页面）就是一个完整的文件夹管理器，GitHub 原生的明亮/暗黑主题自动跟随。

## 和官方 Lists 的区别

| | GitHub 官方 Lists | StarFolder |
| :--- | :--- | :--- |
| 归档逻辑 | 贴标签，加进列表后外面依然重复堆满 | 剪切移动，拖进文件夹后外部立即消失 |
| 操作方式 | 逐个点下拉菜单勾选 | 鼠标拖拽归档，Shift / 勾选多选批量拖拽 |
| 目录层级 | 1 层，最多 32 个 | 无限多级嵌套，文件夹可拖入文件夹 |
| 记忆辅助 | 纯英文仓库名 | 中文别名 + 用途备注，按中文关键词全局搜索 |
| 跨页整理 | 每页 30 个，翻页很痛苦 | 自动拉取全部跨页历史 Star |

顺带几个用起来顺手的小功能：

- 任意仓库详情页右上角 Star 按钮旁会出现「归入收藏文件夹」，点 Star 的当下就能选目录、写中文备注；
- 浏览器工具栏点插件图标，输入中文备注关键词可以直接搜到对应仓库；
- 每次移动都有右下角「撤回」；解散文件夹不会取消你在 GitHub 上的 Star，内部项目会退回上级目录。

## 安装

Chrome / Edge 通用，三步：

1. 下载本项目代码（`<> Code` → `Download ZIP` 解压，或直接 `git clone`）；
2. 浏览器地址栏输入 `chrome://extensions`（Edge 是 `edge://extensions`）；
3. 打开「开发人员模式」，点「加载解压缩的扩展」，选中项目文件夹。

装好后访问你的 GitHub 收藏主页即可。

## 界面预览

![主界面](./screenshots/main.png)

## 数据与隐私

- 纯前端 Manifest V3 扩展，没有第三方服务器，不收集任何数据；
- 所有数据存在浏览器本地（`chrome.storage.local`），可随时导出 `.json` 备份；
- 可选：填入自己的 GitHub Token，把备份同步到你自己的私有 Gist，多台电脑共用。Token 只保存在本地，仅用于请求 `api.github.com`。

## 已知限制

- GitHub 的页面结构经常改版，插件靠 DOM 选择器抓取 Star 列表，GitHub 大改版后可能需要更新选择器（目前兼容新版 DOM 与旧版结构）；
- 不填 Token 时走匿名 API，每小时 60 次请求上限，Star 特别多的时候可能同步不全，此时可以用「网页直连」模式翻页抓取（速度慢一些）；
- 从网页 DOM 抓取时，收藏时间只能按页面顺序近似，拿不到精确时间。

## 作者

[ahgfduh](https://github.com/ahgfduh)

## License

[MIT](./LICENSE)
