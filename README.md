# Binwak

[简体中文](#简体中文) | [English](#english)

---

## 简体中文

**微信小程序版「城市漫步 Bingo 打卡」**——把一张 Bingo 卡变成可拍照打卡、可分享、可导出成拍立得风格图片的小程序。基于 uni-app (Vue 3) + Express / SQLite。

### 创作背景

某天想尝试 NiceTry Bingo，却发现很难找到能用的原图。去[豆瓣](https://www.douban.com/group/topic/292968041/)一看，发现不少小伙伴也在到处求原图。后来虽然找到了[原始网站](https://bingo.moonwillknow.dev)，但要打印出来还是不太方便，于是尝试 vibe coding 开发了 Binwak 小程序。（ps：之所以叫 Binwak，是因为 Citywalk Bingo 这个名字小程序审核不通过 lol）

### 功能一览

- 可配置 Bingo 网格（3×3 ~ 6×6），支持离线安全打卡（勾选项、拍照、短笔记、可选地点名）与联网自动云同步
- 多 Board 管理 — 创建、切换、克隆、收藏，内置主题预设词包（如 Nice Try）并支持用户上传格子配图（UGC）
- 点对点微信卡片分享 + 拍立得风格图片导出（支持切换极简角落标记）
- 可插拔公开模板广场（由 `ENABLE_PLAZA` 控制开关，下一阶段推进，见 #201）

### 灵感来自

- [bingo.moonwillknow.dev](https://bingo.moonwillknow.dev)
- [nicetrypod.com/2024/bingo2nd](https://nicetrypod.com/2024/bingo2nd)

### 开发文档

想跑起来或参与开发？仓库地图、技术栈、目录结构、命令与本地开发流程都在 **[AGENTS.md](AGENTS.md)** 里。贡献流程（建 issue、起 PR、合并）见 **[CONTRIBUTING.md](CONTRIBUTING.md)**。

### License

MIT

---

## English

**A WeChat Mini Program for "city walk" Bingo-style photo check-ins** — turn a Bingo card into something you can fill in with photos, share, and export as Polaroid-style images. Built with uni-app (Vue 3) and an Express / SQLite backend.

### Why this exists

I wanted to try NiceTry Bingo one day, but couldn't find a usable original image. Over on [Douban](https://www.douban.com/group/topic/292968041/), plenty of others were hunting for the same thing. I eventually found the [original site](https://bingo.moonwillknow.dev), but printing it out was still a hassle — so I vibe-coded the Binwak Mini Program. (ps: it's called Binwak because "Citywalk Bingo" failed the Mini Program name review lol)

### Features

- Configurable Bingo grids (3×3 ~ 6×6) with offline-safe check-in (tick, photo, short note, optional location name) and automatic cloud sync
- Multi-board management — create, switch, clone, and favorite boards, with built-in themed preset packs (e.g. Nice Try) and UGC cell artwork
- Peer-to-peer WeChat card sharing + Polaroid-style image export (with a toggleable subtle corner mark)
- Pluggable public Template Plaza (controlled by `ENABLE_PLAZA`, tracked for the next stage in #201)

### Inspired by

- [bingo.moonwillknow.dev](https://bingo.moonwillknow.dev)
- [nicetrypod.com/2024/bingo2nd](https://nicetrypod.com/2024/bingo2nd)

### Developer docs

Want to run it or contribute? The repo map, tech stack, directory layout, commands, and local dev workflow all live in **[AGENTS.md](AGENTS.md)**. For the contribution flow (open an issue, raise a PR, merge), see **[CONTRIBUTING.md](CONTRIBUTING.md)**.

### License

MIT
