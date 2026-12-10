# TeamSpeak 3 Web Bridge / TeamSpeak 3 网页语音桥接

[中文](#中文说明) | [English](#english)

> A browser gateway for an existing TeamSpeak 3 server. Web users and native
> TeamSpeak 3 clients can join the same server, enter the same channels, and
> communicate in real time.
>
> 面向现有 TeamSpeak 3 Server 的网页语音网关。网页用户与官方 TS3 客户端用户
> 可以进入同一服务器、同一频道并实时交流，无需替换原有 TS3 Server。

This is an independent community project and is not affiliated with or endorsed
by TeamSpeak Systems GmbH.

本项目为独立社区项目，与 TeamSpeak Systems GmbH 无隶属或官方授权关系。

---

## 中文说明

### 项目简介

浏览器无法直接使用 TeamSpeak 3 的原生 UDP 语音协议。本项目在浏览器和
TS3 Server 之间建立一层网关：

- 浏览器通过 WebSocket 获取频道、用户、聊天和权限状态。
- 浏览器通过 WebRTC 发送和接收 Opus 语音。
- Node.js 负责 ServerQuery 控制面、WebRTC 信令和会话管理。
- 每个网页用户对应一个独立的 Rust 原生桥接进程。
- 原生桥接进程作为普通 Guest 客户端真正加入 TS3 Server。

因此，网页用户会以 `WebBridge1`、`WebBridge2` 等独立身份出现在 TS3 频道中，
并且可以和官方 TS3 客户端用户双向通话。

### 主要功能

#### 语音桥接

- 网页端与 TS3 客户端双向实时语音。
- 每个网页用户一个独立 TS3 桥接客户端，支持多人同时在线。
- 自动加入服务器默认频道，也可以双击频道直接切换。
- 麦克风静音、服务器声音静音和说话状态同步。
- 单独调整其他用户音量，范围为 `-20 dB` 到 `+20 dB`。
- 每位讲话者独立进行抖动缓冲和丢包补偿，再混合为稳定的 20 ms 音频帧。
- 多人同时讲话时只输出一条连续 WebRTC Opus 流，避免 RTP 时间戳紊乱和卡顿。

#### TS3 服务器与频道

- 显示真实服务器名称、频道树和在线用户。
- 保持 TS3 频道顺序、父子关系、订阅状态和密码频道标记。
- 根据 Guest 的有效权限判断频道是否可加入、是否可订阅以及是否显示频道用户。
- 密码频道在进入前要求输入频道密码。
- 切换频道时移动现有桥接客户端，不重新创建整个语音会话。

#### 聊天与事件

- 服务器聊天、频道聊天和网页端私聊标签页。
- 显示具体用户发送的频道文字消息。
- 记录用户进入、离开服务器及移动频道等事件。
- 双击其他用户可以打开私聊标签页。

#### 浏览器端音频处理

- Volume Gate 语音激活阈值和本地麦克风测试。
- DeepFilterNet 浏览器端降噪。
- 自研 GTCRN 类流式降噪模型。
- 模型通过 WebAssembly / ONNX Runtime Web 在用户电脑上推理，不占用服务器推理资源。
- 降噪模型互斥选择，并分别提供四档处理强度。

#### 稳定性与运维

- WebSocket 心跳、WebRTC ICE 状态和原生进程生命周期管理。
- 启停操作串行化，防止连续操作产生多个残留 WebBridge。
- TS3 Anti-Flood 封禁冷却和失败重试保护。
- 服务崩溃日志与网页用户异常离开日志分目录保存。
- 启动时自动清理旧运行日志，避免长期占用磁盘。
- Windows Server 图形化一键部署，可生成 `.env`、配置防火墙并重置本机
  `serveradmin` 密码。

### 系统架构

```text
Browser
  |-- WebSocket: 连接、频道、聊天、状态和 WebRTC 信令
  |-- WebRTC: Opus RTP 音频
  v
Node.js Gateway
  |-- TCP 10011 --> TeamSpeak ServerQuery 控制面
  |-- JSON Lines --> 每用户一个 Rust 原生桥接进程
  v
Native Rust Bridge
  |-- TS3 原生语音连接 / UDP 9987
  v
TeamSpeak 3 Server <--> 官方 TeamSpeak 3 客户端
```

- **控制面**：ServerQuery 提供服务器、频道、用户、权限、聊天和事件信息。
- **媒体面**：Rust 桥接进程处理 TS3 连接、Opus 转码、抖动缓冲、混音和音量。

### 技术栈

| 层级 | 技术 |
| --- | --- |
| 前端 | HTML、CSS、JavaScript、Web Audio API、WebRTC |
| 网关 | Node.js 18、Express、ws、werift |
| TS3 控制面 | Raw ServerQuery TCP |
| 原生语音桥接 | Rust、tsclientlib、Opus |
| 浏览器降噪 | WebAssembly、ONNX Runtime Web、DeepFilterNet、GTCRN |
| 部署目标 | Windows Server 2012 R2 或更新版本 |

### 快速部署

#### Windows 一键部署

1. 下载或克隆本仓库。
2. 以管理员身份运行 `一键部署.cmd`。
3. 在弹窗中填写 TS3 地址、ServerQuery 端口、用户名和密码。
4. 部署完成后运行 `一键启动.cmd`。
5. 浏览器访问 `http://服务器地址:3050`。

仓库包含 Windows Server 2012 R2 可用的 Node.js `18.20.8` 安装包。

#### 手动部署

```powershell
npm ci --omit=dev
Copy-Item .env.example .env
notepad .env
npm run check:runtime
npm start
```

真实语音桥接至少需要以下配置：

```env
VOICE_BRIDGE_ADAPTER=process
TS3_BRIDGE_COMMAND=bin\teamspeak-web-native-bridge.exe --host {host} --port {serverPort} --nickname "{nickname}" --channel {channelId} --channel-name "{channelName}" --server-password "{serverPassword}" --channel-password "{channelPassword}"
TS3_BRIDGE_JOIN_CHECK=1
BRIDGE_TS3_SEND_AUDIO=bot-transcode
BRIDGE_ENABLE_TS3_BOT_MODE=1
BRIDGE_TS3_BOT_CODEC=voice
```

不要提交真实 `.env`。项目的 `.gitignore` 已默认排除该文件。

### 网络端口

| 端口 | 协议 | 用途 | 建议开放范围 |
| --- | --- | --- | --- |
| `3050` | TCP | 网页和 WebSocket | 公网或反向代理 |
| `9987` | UDP | TS3 语音服务器 | TS3 客户端与桥接进程 |
| `40000-40100` | UDP | 服务端 WebRTC ICE/RTP | 网页用户公网访问 |
| `10011` | TCP | Raw ServerQuery | 仅本机或可信管理网络 |

生产环境应使用 HTTPS。公网 WebRTC 无法直连时，需要在
`WEBRTC_ICE_SERVERS` 中配置 TURN 服务。

### 测试

```powershell
npm run test:all
npm run test:native-loopback
npm run check:native-bridge
```

`test:all` 覆盖桥接进程、频道加入检查、RTP 音频、回环、ICE、WebRTC Offer、
单会话保护、启动失败冷却和 ServerQuery 空闲连接。

### 重要限制

- 每个网页用户会占用一个 TS3 客户端席位和一个原生桥接进程。
- 当前会话保存在单台 Node.js 进程内，尚未实现 Redis 多节点协调。
- ServerQuery 账号应遵循最小权限原则，不建议在公网暴露 `10011`。
- 公网使用麦克风应部署 HTTPS，并为复杂 NAT 网络准备 TURN。
- 原生桥接依赖社区 TS3 协议实现，不是官方 TeamSpeak SDK。
- Windows Server 2012 R2 和 Node.js 18 已超出厂商安全支持周期。

更多资料：

- [桥接进程协议](docs/bridge-protocol.md)
- [原生桥接说明](native-bridge/README.md)
- [自研降噪训练工程](ml/ts3_denoiser/README.md)

---

## English

### Overview

Web browsers cannot connect directly to TeamSpeak 3's native UDP voice
protocol. This project provides a gateway between a browser and an existing
TS3 server:

- The browser receives channels, users, chat, permissions, and events over WebSocket.
- WebRTC carries Opus audio between the browser and the Node.js gateway.
- Node.js manages ServerQuery, signaling, sessions, and native bridge processes.
- Every web user gets an isolated Rust bridge process.
- Each bridge joins the TS3 server as a real Guest client.

Web users therefore appear as independent clients such as `WebBridge1` and
`WebBridge2`, while native TS3 clients continue to use the same server normally.

### Key Features

#### Voice bridge

- Full-duplex voice between web users and native TS3 clients.
- One independent TS3 bridge client per browser user.
- Automatic default-channel join and direct channel switching.
- Microphone mute, server-output mute, and talking-state synchronization.
- Per-user volume control from `-20 dB` to `+20 dB`.
- Per-speaker jitter buffering and packet-loss handling.
- Fixed 20 ms multi-speaker mixing into one continuous WebRTC Opus stream.

#### Server and channel support

- Live server name, channel tree, and connected users.
- TS3 channel order, hierarchy, subscription state, and password indicators.
- Guest join/subscribe permission checks before exposing users or entering a channel.
- Password prompt and validation for protected channels.
- Channel moves reuse the existing native session instead of reconnecting it.

#### Chat and events

- Server, channel, and web private-chat tabs.
- Named channel messages and connection/move/disconnection events.
- Double-click a user to open a private-chat tab.

#### Client-side audio processing

- Volume Gate threshold control and local microphone testing.
- DeepFilterNet noise suppression.
- A custom streaming GTCRN-style denoiser.
- WebAssembly and ONNX Runtime Web inference on each user's computer.
- Mutually exclusive denoiser selection with four strength levels per model.

#### Reliability and deployment

- WebSocket heartbeat, ICE diagnostics, and native process lifecycle management.
- Serialized start/stop operations to prevent duplicate bridge clients.
- TS3 anti-flood cooldowns and failed-session cleanup.
- Separate crash and unexpected-disconnection diagnostics.
- Windows graphical one-click deployment, firewall setup, `.env` generation,
  and local `serveradmin` password reset support.

### Architecture

```text
Browser
  |-- WebSocket control and signaling
  |-- WebRTC Opus RTP
  v
Node.js Gateway
  |-- TCP 10011 --> TeamSpeak ServerQuery control plane
  |-- JSON Lines --> one Rust process per web user
  v
Native Rust Bridge
  |-- native TS3 voice connection / UDP 9987
  v
TeamSpeak 3 Server <--> official TeamSpeak 3 clients
```

The design separates the **control plane** from the **media plane**. ServerQuery
provides metadata, permissions, text messages, and events. The native Rust
bridge handles TS3 connectivity, Opus processing, jitter buffering, mixing,
and client volume.

### Quick Start

#### Windows one-click deployment

1. Download or clone this repository.
2. Run `一键部署.cmd` as Administrator.
3. Enter the TS3 and ServerQuery settings in the deployment window.
4. Run `一键启动.cmd` after deployment.
5. Open `http://server-address:3050`.

The repository includes Node.js `18.20.8` for Windows Server 2012 R2 compatibility.

#### Manual installation

```powershell
npm ci --omit=dev
Copy-Item .env.example .env
notepad .env
npm run check:runtime
npm start
```

Do not commit a real `.env` file. It is excluded by the repository's `.gitignore`.

### Required Ports

| Port | Protocol | Purpose | Exposure |
| --- | --- | --- | --- |
| `3050` | TCP | Web UI and WebSocket | Public or reverse proxy |
| `9987` | UDP | TS3 voice server | TS3 clients and bridge processes |
| `40000-40100` | UDP | Server-side WebRTC ICE/RTP | Public web voice access |
| `10011` | TCP | Raw ServerQuery | Localhost or trusted admin network only |

Use HTTPS in production. Configure a TURN server through
`WEBRTC_ICE_SERVERS` when direct WebRTC connectivity is not possible.

### Tests

```powershell
npm run test:all
npm run test:native-loopback
npm run check:native-bridge
```

The Node.js suite covers process protocol handling, bridge join checks, RTP
audio, loopback, ICE configuration, WebRTC offers, single-session guards,
failure cooldowns, and idle ServerQuery connections.

### Known Limitations

- Every web user consumes one TS3 client slot and one native process.
- Session state is currently local to a single Node.js instance.
- ServerQuery must be protected and should use a least-privilege account.
- Public microphone access requires HTTPS; restrictive NATs may require TURN.
- The native bridge uses a community TS3 protocol implementation, not the official SDK.
- Windows Server 2012 R2 and Node.js 18 are outside current vendor security support.

Additional documentation:

- [Bridge process protocol](docs/bridge-protocol.md)
- [Native bridge](native-bridge/README.md)
- [Custom denoiser training project](ml/ts3_denoiser/README.md)
