# Live Studio 直播工作台

基于 Electron + WebRTC 的直播小软件：Electron 内置 HTTP / WebSocket 服务，主播端采集屏幕或摄像头并开播，观众用浏览器打开链接即可实时观看，无需安装插件。

| 浅色主题 | 深色主题 |
| --- | --- |
| ![浅色主题](docs/host-light.png) | ![深色主题](docs/host-dark.png) |

## 功能

- 屏幕共享与摄像头可同时开启：屏幕为主画面，摄像头以右下角圆角画中画叠加（Canvas 合成，最高 1920×1080）；也可只用其中一个
- 桌面端提供屏幕与窗口选择弹窗；直播过程中可随时增删屏幕/摄像头来源
- 麦克风 + 系统声音自动混音，各自提供音量滑块（拖到 0 即静音 / 关闭采集，实时生效）
- 直播间号与观看链接常驻显示在直播画面上方，开播前即可复制/预览；支持多个观众同时观看并显示人数
- 观众端：全屏观看、自动重连、顶部可直接编辑直播间号切换直播间（回车或失焦）
- 明暗主题切换：默认跟随系统，右上角一键切换并记住选择（主播端与观众端独立）
- 输出分辨率：原始 / 1920×1080 / 1280×720 / 854×480，直播中切换立即生效
- 码率设置：自动 / 0.5–12 Mbps，直播中切换立即生效
- 延迟缓存：0.5 / 1 / 2 / 5 秒，通过 WebRTC `jitterBufferTarget` 增加观众端接收缓冲
- 语音频道：主播和观众共用，语音经 WebSocket 服务器转发（16kHz 单声道 PCM），观众之间无需 P2P 直连 / NAT 打洞；支持成员列表
- 观众端音量调节：播放音量滑块（直播画面 + 语音输出）与语音麦克风音量滑块，设置会记住
- 局域网直连即可观看；外网访问用独立穿透软件转发本机端口（本软件不内置穿透功能）

## 环境要求

- Windows 10 / 11（系统声音采集依赖 Windows 的 loopback 功能，仅 Windows 支持）
- Node.js 18+（推荐 22）
- 首次 `npm install` 需要联网下载 Electron

## 快速开始

方式一（推荐）：双击 `live-studio.exe` —— 带图标的无黑窗启动器；程序已在运行时再次双击会切回已有窗口。首次运行若缺少依赖，会弹出进度窗口并在后台执行 `npm install` 完成初始化后再启动（需要已安装 Node.js 18+）。

方式二：双击 `run.bat`（首次会自动安装依赖，并显示控制台日志）

方式三：命令行

```bash
npm install
npm start
```

仅启动服务端（不打开桌面窗口，用浏览器当主播端）：

```bash
npm run server
```

然后浏览器打开 `http://localhost:3000/`（此时屏幕共享使用浏览器自带的来源选择器）。

## 使用说明

1. 在右侧「画面来源」点击「共享屏幕」和/或「摄像头」：两者都开启时会合成「屏幕 + 右下角摄像头画中画」；再点一次已激活的按钮可关闭该来源。
2. 拖动「麦克风」「系统声音」滑块调节音量（拖到 0 即静音 / 关闭采集）。
3. 画面上方的信息栏会常驻显示直播间号和观看链接；点击「开始直播」后开始推流，直播中也可继续开关来源。
4. 点「复制」把链接发给观众，或点「打开」在本机打开观众页；观众端也可以在顶部直接输入直播间号（回车切换）。
5. 点「结束直播」停止推流，点「停止预览」关闭采集。

## 开发与构建

```bash
npm install          # 安装依赖
npm start            # 启动桌面端
npm run server       # 仅启动本地服务（浏览器主播模式）
npm run icon         # 重新生成图标：assets/icon.ico + public/icon.png
npm run launcher     # 重新编译启动器 live-studio.exe（使用系统自带 .NET Framework csc）
npm run pack         # electron-builder 生成解包目录 release/win-unpacked（用于自测）
npm run dist         # electron-builder 生成 NSIS 安装包 + 便携版到 release/
```

> 打包产物面向普通用户（无需 Node.js）：`release/LiveStudio-Setup-1.0.0.exe`（安装版）和 `release/LiveStudio-Portable-1.0.0.exe`（便携版）。

- 图标由 `scripts/make-icon.js` 用纯 Node 生成（蓝紫渐变圆角方块 + 白色播放三角，多尺寸 ICO）
- 启动器源码在 `launcher/Launcher.cs`，编译产物为根目录 `live-studio.exe`

## 外网访问

软件本身不含内网穿透，只在本机监听端口（默认 `3000`，被占用时自动顺延）。需要外网观看时，用任意穿透/端口映射软件转发本机端口，例如：

- frp / rathole（需公网 VPS）
- Cloudflare Tunnel（`cloudflared`）
- ngrok / cpolar / 花生壳 / localtunnel 等

转发后，把观看链接中的 `http://内网IP:端口` 替换为穿透地址（如 `https://xxxx.example.com/watch?room=XXXXXX`）。注意隧道需支持 WebSocket（路径 `/ws`）。

## 说明与限制

- 直播视频采用 WebRTC P2P：默认使用 Cloudflare / 小米 / Google 的 STUN，局域网内不依赖 STUN；跨公网复杂 NAT 环境需自备 TURN（在 `public/host.js`、`public/viewer.js` 的 `ICE_SERVERS` 中添加）。语音频道已改为 WS 中继，不受此限制。
- 主播端需要为每个观众单独推一路流；观众数很多（几十人以上）建议改用 SFU 方案。
- 语音频道走 WS 中继，每人约 32 KB/s 带宽，延迟比直连略高（约 100–300ms）。
- 观众端麦克风（语音频道发言）只能在 HTTPS 或 localhost 页面使用；普通局域网 HTTP 页面可正常看直播。
- 观众端浏览器限制自动播放声音时，页面会显示「点击播放」按钮。

## 项目结构

```
live-studio/
├─ live-studio.exe       可视化启动器（带图标，无控制台窗口）
├─ run.bat               批处理启动脚本（自动安装依赖并显示日志）
├─ main.js               Electron 主进程
├─ preload.js            向主播页暴露 desktopAPI
├─ assets/icon.ico       多尺寸应用图标
├─ launcher/Launcher.cs  启动器源码
├─ scripts/              图标生成与启动器构建脚本
├─ docs/                 README 截图
├─ server/
│  ├─ server.js          HTTP 静态服务 + WebSocket 信令 / 语音中继
│  └─ standalone.js      仅启动服务端（浏览器主播模式）
└─ public/
   ├─ index.html         主播端
   ├─ icon.png           网页 favicon
   ├─ host.js            采集、混音、开播、多观众 WebRTC 推流
   ├─ voice.js           语音频道模块（WebSocket 中继 + PCM 采集/播放）
   ├─ watch.html         观众端
   ├─ viewer.js          观看端 WebRTC 接收与自动重连
   └─ styles.css         界面样式
```

## 代码签名

`electron-builder.yml` 已配置好自动签名（SHA-256 + RFC3161 时间戳），打包时只需提供代码签名证书，程序 exe、卸载器、安装包和便携版都会自动签名。

**方式一：PFX 证书（环境变量，推荐）**

```powershell
$env:CSC_LINK = "C:\path\to\cert.pfx"      # 或 base64 编码的 pfx 内容
$env:CSC_KEY_PASSWORD = "your-password"
npm run dist
```

GitHub Actions 里把 `CSC_LINK`、`CSC_KEY_PASSWORD` 存到 Secrets，在构建步骤注入同名环境变量即可。

**方式二：证书已安装在 Windows 证书存储（UKey / 云 HSM）**

在 `electron-builder.yml` 的 `win.signtoolOptions` 下加证书指纹：

```yaml
signtoolOptions:
  certificateSha1: "<证书 SHA1 指纹>"
```

（`signtoolOptions.sign` 也可指向自定义签名脚本，接入云签名服务商 CLI。）

打包后验证签名：

```powershell
Get-AuthenticodeSignature "release\LiveStudio-Setup-1.0.0.exe" | Format-List Status, SignerCertificate
```

未配置证书时 electron-builder 会自动跳过签名，用户首次运行可能出现 SmartScreen「未知发布者」提示。

## 许可

[MIT License](LICENSE)
