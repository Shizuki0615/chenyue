# Mochi Android 壳（WebView + 原生前台服务）

纯网页 PWA 无法创建原生前台服务。这个工程把线上页面装进一个 WebView，并在同一进程里常驻一个
`mediaPlayback` 类型的前台服务：常驻通知 + 近静音循环 + PARTIAL_WAKE_LOCK，系统不会因为
「页面在后台」就冻结进程。

## 编译

1. 安装 Android Studio（自带 JDK / SDK）。
2. `File → Open` 选择本目录 `android-shell`，等待 Gradle 同步（首次会下载 AGP 8.5.2）。
3. 连接手机，点 Run；或 `Build → Generate Signed Bundle / APK` 生成签名 APK 后安装。

> 仓库里没有放 Gradle Wrapper 的 jar；Android Studio 打开时会自动补全，或在本目录执行
> `gradle wrapper` 生成。

## 安装后必须做的系统设置

- 允许通知（Android 13+ 会弹权限）
- 电池 → 无限制 / 不优化（首次打开会弹「忽略电池优化」）
- 允许自启动 / 后台活动（HyperOS、MIUI、ColorOS 等）
- 最近任务里给 Mochi 上锁
- 关闭「闲置应用自动暂停」

## 结构

- `MainActivity.java`：WebView 加载 `https://shizuki0615.github.io/chenyue/`，不调用
  `onPause/pauseTimers`，切后台 JS 继续跑；按页面开关起停前台服务；申请忽略电池优化。
- `KeepAliveService.java`：`startForeground(..., FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)`，
  **不播任何音频**（#1705：录音频会挂在 MUSIC 流上，等于在系统眼里「本站正在放媒体」＝压低别的
  App 的音乐，且网页开关关不掉它），只持有 WakeLock 保进程；页面开「后台通知」或「后台保活」
  才启动，两个都关就停。
- `AndroidManifest.xml`：已声明 `FOREGROUND_SERVICE_MEDIA_PLAYBACK`、`POST_NOTIFICATIONS`、
  `WAKE_LOCK`、`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`，服务类型 `mediaPlayback`。

## 边界

- 前台服务能大幅降低被冻结/回收的概率，但用户在系统里「强行停止」仍会杀死进程。
- 厂商省电策略（HyperOS 等）还需要上面的白名单设置，否则仍可能被杀。
- WebView 的 `setInterval` 在后台可能被 Chromium 节流到每分钟一次；切歌靠 `ended` 事件
  （不受节流影响），页面内已有曲尾预取，不依赖网络。
- 页面从线上加载，网页更新无需重新打包 APK；只有原生壳改动才需要重新编译。
