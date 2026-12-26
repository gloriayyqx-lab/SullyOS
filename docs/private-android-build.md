# 自用 Android 安装包（private-mod）

本地 Capacitor 壳，无需 Cloudflare 网页即可启动。安卓工程由脚本从仓库的 Capacitor 6 模板创建，安装 ID 为 `com.gloriayyqx.sullyos`，与官方包独立。现有 Java namespace 保持不变，以便复用原生插件。无需把原作者的外部 Android 壳复制过来。

## 首次准备（Windows）

1. 安装 JDK 17、Android Studio。在 SDK Manager 安装 Android SDK Platform 34、Android SDK Build-Tools 34 和 Platform-Tools。将 `JAVA_HOME` 指向 JDK 17，SDK 不在默认位置时使用 `-AndroidSdkRoot` 参数。
2. 在项目目录运行 `pnpm install`。本地只生成壳、未构建 APK 时可执行 `powershell -ExecutionPolicy Bypass -File scripts/build-private-android.ps1 -PrepareOnly`。
3. 在可联网下载 Gradle/Maven 依赖的 PowerShell 终端执行：

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/build-private-android.ps1
   ```

   如需指定路径，追加 `-JavaHome '实际 JDK 17 路径' -AndroidSdkRoot '实际 SDK 路径'`。
4. 首次签名时在终端设置自己的密码；之后签名使用同一密钥。安装包生成在 `output/private-android/SullyOS-private.apk`。保管 `.private-android-signing/sully-private.p12` 及密码，不上传、不分享。换电脑构建也需使用同一密钥；已安装的 APK 的包名与签名一致才能覆盖升级。

## 更新与边界

私有 APK 的八张 Sully 内置表情在构建前由 `scripts/prepare-private-stickers.ps1` 从已有官方素材仓库下载，并校验 PNG，保存在被 Git 忽略的 `public/sully/private-stickers/`。打包会检查八张图片均进入 dist。已有合法原图直接复用；下载失败会停止，不会生成缺少内置表情的包。若电脑需要代理，构建时追加 `-StickerProxy 'http://127.0.0.1:7890'`（替换为实际可用的代理）；也可将官方八张原始 PNG 按脚本列出的文件名手动放入上述目录。签名和包名保持原样。

旧官网导出的纯链接表情 ZIP 不能自动携带原图。如手机无法访问图床，把 ZIP 中的 `sully-stickers.json` 解压到电脑，运行 `node scripts/make-offline-stickers.mjs "完整清单路径" "output/private-android/stickers-offline.zip" "http://127.0.0.1:7890"`（无代理时省略最后一项）。脚本只处理 v2 纯链接清单，保留原格式及同名同来源标记、不改变输入、不覆盖已有输出文件，所有图片成功才写 ZIP。将 ZIP 导入新版 APK，即可原地补齐匹配的外链表情；网络或图床仍不可达时不会生成不完整包。

只需恢复某一图床时，可追加第四个参数（如 `i.postimg.cc`）；仅处理该域名的表情，其他图片与原清单保持不变。若无需代理但要指定域名，第三个参数传空字符串。

每次切换或更新 `private-mod` 后重跑脚本即可。`android/`、签名目录、产物均不提交 Git；原有 iOS 工程和其他安卓壳不改。脚本拒绝覆盖没有自用壳标记的已有安卓工程。设置中用户自选的网络代理、模型 API 和备份流程保持不变；安装包另有独立本地数据空间，首次请从网页版导出备份再导入。安卓系统自动备份关闭，由应用自身备份流程管理。

自用包使用正式 Vite 模式，不带原作者 `.env.capacitor` 所配置的 APK 更新地址、统计或 FCM 原生推送。联网模型、Embedding 和其他服务仍需实际可用的网络；不会随 APK 离线作答。原生闹钟、沉浸、同行视频和桌宠沿用仓库同步脚本，但真机功能必须另行确认。Live2D 离线资源按 [`public/vendor/README.md`](../public/vendor/README.md) 单独准备。前端正常用户无开发角标和默认调试浮球，设置页临时解锁不变。
