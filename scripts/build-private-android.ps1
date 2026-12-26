[CmdletBinding()]
param(
    [switch]$PrepareOnly,
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$AndroidSdkRoot = $env:ANDROID_HOME,
    [string]$StickerProxy = ''
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$android = Join-Path $root 'android'
$identity = 'com.gloriayyqx.sullyos'
$marker = Join-Path $android '.sully-private-wrapper'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Invoke-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed (exit code $LASTEXITCODE)" }
}
function Write-Text([string]$Path, [string]$Content) {
    [IO.File]::WriteAllText($Path, $Content, $utf8)
}

function Initialize-PrivateAndroid {
    if (-not (Test-Path -LiteralPath $android)) {
        Invoke-Checked 'pnpm' @('exec', 'cap', 'add', 'android')
        Write-Text $marker $identity
    }
    if (-not (Test-Path -LiteralPath $marker) -or (Get-Content -LiteralPath $marker -Raw).Trim() -ne $identity) {
        throw 'The android directory is not this private wrapper. Refusing to modify an existing native project.'
    }
    $gradle = Join-Path $android 'app/build.gradle'
    $text = [IO.File]::ReadAllText($gradle)
    if ($text -notmatch 'namespace\s+["'']com\.aetheros\.simulator["'']') { throw 'Unexpected Android namespace' }
    if ($text -notmatch 'applicationId\s+["''](com\.aetheros\.simulator|com\.gloriayyqx\.sullyos)["'']') { throw 'Unexpected Android installation identity' }
    $text = $text -replace 'applicationId\s+["'']com\.aetheros\.simulator["'']', "applicationId `"$identity`""
    Write-Text $gradle $text

    # Keep the original Java namespace for the existing native bridges, but install
    # the private app beside (not over) the official app.
    $main = Join-Path $android 'app/src/main'
    $strings = Join-Path $main 'res/values/strings.xml'
    $text = [IO.File]::ReadAllText($strings)
    $text = $text -replace '(<string name="(?:package_name|custom_url_scheme)">)com\.aetheros\.simulator(</string>)', ('${1}' + $identity + '${2}')
    Write-Text $strings $text

    # Use the repository's own icon instead of the blank Capacitor template icon.
    $drawable = Join-Path $main 'res/drawable-nodpi'
    New-Item -ItemType Directory -Path $drawable -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $root 'public/icons/icon-512.png') -Destination (Join-Path $drawable 'sully_private_icon.png') -Force
    $manifest = Join-Path $main 'AndroidManifest.xml'
    $text = [IO.File]::ReadAllText($manifest)
    $text = $text -replace 'android:icon="@mipmap/ic_launcher"', 'android:icon="@drawable/sully_private_icon"'
    $text = $text -replace 'android:roundIcon="@mipmap/ic_launcher_round"', 'android:roundIcon="@drawable/sully_private_icon"'
    # The application has its own explicit, user-controlled backup/import flow.
    $text = $text -replace 'android:allowBackup="true"', 'android:allowBackup="false"'
    Write-Text $manifest $text

    & (Join-Path $PSScriptRoot 'sync-android-microphone.ps1') -WrapperRoot $root
    # The alarm synchronizer also initializes onCreate on a new Capacitor template.
    foreach ($script in 'sync-native-system-alarm.mjs', 'sync-native-immersive.mjs', 'sync-native-companion-video.mjs', 'sync-native-desktop-pet.mjs') {
        Invoke-Checked 'node' @((Join-Path $PSScriptRoot $script), $root)
    }
}

function Sync-PrivateAssets {
    Invoke-Checked 'pnpm' @('exec', 'cap', 'sync', 'android')
    $configPath = Join-Path $android 'app/src/main/assets/capacitor.config.json'
    $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $config.appId = $identity
    if ($config.server -and $config.server.url) { throw 'Remote server URL is not allowed in the private offline package' }
    Write-Text $configPath ($config | ConvertTo-Json -Depth 20)
}

Push-Location $root
try {
    if (-not (Test-Path -LiteralPath 'node_modules/@capacitor/android')) { throw 'Run pnpm install first.' }
    if (-not $PrepareOnly) {
        if (-not $JavaHome -or -not (Test-Path -LiteralPath (Join-Path $JavaHome 'bin/java.exe'))) {
            throw 'JDK 17 is required. Install it and pass -JavaHome or set JAVA_HOME.'
        }
        $env:JAVA_HOME = (Resolve-Path -LiteralPath $JavaHome).Path
        # Gradle 8.2 belongs to the existing Capacitor 6 template; use JDK 17.
        $release = Join-Path $env:JAVA_HOME 'release'
        if (-not (Test-Path -LiteralPath $release) -or (Get-Content -LiteralPath $release -Raw) -notmatch 'JAVA_VERSION="17(?:\.|\")') { throw 'Please use JDK 17 (not Java 8 or a newer JBR).' }
        if (-not $AndroidSdkRoot) { $AndroidSdkRoot = $env:ANDROID_SDK_ROOT }
        if (-not $AndroidSdkRoot) { $AndroidSdkRoot = Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
        if (-not (Test-Path -LiteralPath (Join-Path $AndroidSdkRoot 'platforms/android-34/android.jar'))) { throw 'Install Android SDK Platform 34 and pass -AndroidSdkRoot if needed.' }
        $env:ANDROID_HOME = (Resolve-Path -LiteralPath $AndroidSdkRoot).Path
        $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
        $tools = Get-ChildItem -LiteralPath (Join-Path $env:ANDROID_HOME 'build-tools') -Directory | Where-Object { (Test-Path -LiteralPath (Join-Path $_.FullName 'apksigner.bat')) -and (Test-Path -LiteralPath (Join-Path $_.FullName 'zipalign.exe')) } | Sort-Object Name -Descending | Select-Object -First 1
        if (-not $tools) { throw 'Install Android SDK Build-Tools 34.' }

        # Do not use the author's private .env.capacitor (native FCM, analytics,
        # and upstream APK updater). This app owns its installation/update flow.
        $env:NODE_OPTIONS = '--max-old-space-size=4096'
        $env:VITE_HIDE_BUILD_BADGE = '1'
        $env:VITE_SHOW_BUILD_BADGE = '0'
        $env:VITE_AMSG_NATIVE_PUSH = 'false'
        $env:VITE_AMSG_DEFAULT_WORKER_URL = ''
        $env:VITE_APK_UPDATE_MANIFEST_URL = ''
        $env:VITE_UMAMI_SCRIPT_URL = ''
        $env:VITE_UMAMI_WEBSITE_ID = ''
        if (-not (Test-Path -LiteralPath 'public/vendor/live2dcubismcore.min.js')) { Write-Warning 'Optional Live2D core is absent. See public/vendor/README.md if you need the bundled offline Live2D runtime.' }
        & (Join-Path $PSScriptRoot 'prepare-private-stickers.ps1') -ProxyUrl $StickerProxy
        $env:VITE_PRIVATE_BUNDLED_STICKERS = '1'
        Invoke-Checked 'pnpm' @('run', 'build')
        foreach ($file in 'see.png','fight.png','w.png','night.png','an.png','sDN.png','wait.png','sorry.png') {
            if (-not (Test-Path -LiteralPath (Join-Path $root "dist/sully/private-stickers/$file"))) { throw "Build is missing bundled sticker $file" }
        }
    }

    Initialize-PrivateAndroid
    if (Test-Path -LiteralPath 'dist/index.html') { Sync-PrivateAssets }
    if ($PrepareOnly) {
        Write-Host 'Private Android project prepared. No APK has been built or signed.'
        exit 0
    }

    Push-Location $android
    try { Invoke-Checked (Join-Path $android 'gradlew.bat') @('assembleRelease') }
    finally { Pop-Location }

    $unsigned = Join-Path $android 'app/build/outputs/apk/release/app-release-unsigned.apk'
    if (-not (Test-Path -LiteralPath $unsigned)) { throw 'Expected unsigned release APK not found.' }
    $keystoreDir = Join-Path $root '.private-android-signing'
    New-Item -ItemType Directory -Path $keystoreDir -Force | Out-Null
    $key = Join-Path $keystoreDir 'sully-private.p12'
    if (-not (Test-Path -LiteralPath $key)) {
        Write-Host 'Creating your private signing key. Choose a strong password; keep this file and password safe for future updates.'
        Invoke-Checked (Join-Path $env:JAVA_HOME 'bin/keytool.exe') @('-genkeypair','-keystore',$key,'-storetype','PKCS12','-alias','sully-private','-keyalg','RSA','-keysize','2048','-validity','10000','-dname','CN=SullyOS Private')
    }
    $out = Join-Path $root 'output/private-android'
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    $aligned = Join-Path $out 'aligned-unsigned.apk'
    $apk = Join-Path $out 'SullyOS-private.apk'
    Invoke-Checked (Join-Path $tools.FullName 'zipalign.exe') @('-f','-p','4',$unsigned,$aligned)
    Invoke-Checked (Join-Path $tools.FullName 'apksigner.bat') @('sign','--ks',$key,'--ks-key-alias','sully-private','--out',$apk,$aligned)
    Invoke-Checked (Join-Path $tools.FullName 'apksigner.bat') @('verify','--verbose',$apk)
    Write-Host "Signed private APK: $apk"
} finally { Pop-Location }
