#!/usr/bin/env bash
# ==============================================================================
# Remora Release Build Script
# 
# 一键生产 Release 构建与产物归档脚本
# 输出目标: release/${OS}_${ARCH} (例如: release/linux_x64)
# ==============================================================================

set -euo pipefail

# 颜色配置
if [ -t 1 ]; then
  BOLD="\033[1m"
  RED="\033[31m"
  GREEN="\033[32m"
  YELLOW="\033[33m"
  BLUE="\033[34m"
  CYAN="\033[36m"
  NC="\033[0m" # No Color
else
  BOLD=""
  RED=""
  GREEN=""
  YELLOW=""
  BLUE=""
  CYAN=""
  NC=""
fi

log_info() {
  echo -e "${BLUE}${BOLD}[INFO]${NC} $*"
}

log_success() {
  echo -e "${GREEN}${BOLD}[SUCCESS]${NC} $*"
}

log_warn() {
  echo -e "${YELLOW}${BOLD}[WARN]${NC} $*"
}

log_error() {
  echo -e "${RED}${BOLD}[ERROR]${NC} $*" >&2
}

# 确保在项目根目录下执行
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

# 自动提升当前 shell 进程及其子进程的文件描述符上限 (避免 Tauri CLI / Vite / Cargo 在多文件遍历与打包阶段触发 Too many open files (EMFILE) 崩溃)
CURRENT_NOFILE=$(ulimit -Sn 2>/dev/null || echo 1024)
if [ "${CURRENT_NOFILE}" != "unlimited" ] && [ "${CURRENT_NOFILE}" -lt 65535 ] 2>/dev/null; then
  TARGET_NOFILE=65535
  HARD_NOFILE=$(ulimit -Hn 2>/dev/null || echo 65535)
  if [ "${HARD_NOFILE}" != "unlimited" ] && [ "${TARGET_NOFILE}" -gt "${HARD_NOFILE}" ] 2>/dev/null; then
    TARGET_NOFILE="${HARD_NOFILE}"
  fi
  if ulimit -n "${TARGET_NOFILE}" 2>/dev/null; then
    log_info "自动提升系统文件描述符上限: ${CURRENT_NOFILE} -> $(ulimit -Sn 2>/dev/null || echo "${TARGET_NOFILE}")"
  fi
fi

# 自动检测与提升 Linux inotify 实例限制 (避免 Tauri CLI 文件监听器因 max_user_instances 耗尽触发 Too many open files 崩溃)
if [ -f "/proc/sys/fs/inotify/max_user_instances" ]; then
  CURRENT_INSTANCES=$(cat /proc/sys/fs/inotify/max_user_instances 2>/dev/null || echo 128)
  if [ "${CURRENT_INSTANCES}" -lt 512 ] 2>/dev/null; then
    if [ "$(id -u)" -eq 0 ]; then
      sysctl -w fs.inotify.max_user_instances=1024 >/dev/null 2>&1 || true
      sysctl -w fs.inotify.max_user_watches=524288 >/dev/null 2>&1 || true
      log_info "自动提升 Linux inotify 实例上限: ${CURRENT_INSTANCES} -> $(cat /proc/sys/fs/inotify/max_user_instances 2>/dev/null || echo 1024)"
    else
      log_warn "当前 Linux inotify 实例上限较低 (${CURRENT_INSTANCES})，若构建失败建议执行: sudo sysctl -w fs.inotify.max_user_instances=1024"
    fi
  fi
fi

# 自动加载 .env 环境变量 (如果存在，用于读取 Android 签名密钥等配置)
if [ -f "${SCRIPT_DIR}/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "${SCRIPT_DIR}/.env"
  set +a
fi

# 提取项目版本号 (优先从 tauri.conf.json 读取，兜底从 package.json 读取)
APP_VERSION=""
if [ -f "${SCRIPT_DIR}/src-tauri/tauri.conf.json" ]; then
  APP_VERSION="$(grep '"version"' "${SCRIPT_DIR}/src-tauri/tauri.conf.json" | head -n 1 | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || echo '')"
fi
if [ -z "$APP_VERSION" ] && [ -f "${SCRIPT_DIR}/package.json" ]; then
  APP_VERSION="$(grep '"version"' "${SCRIPT_DIR}/package.json" | head -n 1 | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || echo '')"
fi
APP_VERSION="${APP_VERSION:-0.1.0}"

# 打印帮助信息
show_help() {
  cat << EOF
Remora 跨平台 Release 构建脚本

用法:
  ./build.sh [选项]

平台归档目录 (release/ 下清晰划分两大平台):
  - 桌面端 (Linux / Windows / macOS): release/desktop/
  - 手机端 (Android APK):             release/android/

选项:
  --apk, --android   构建 Android APK 安装包，归档到 release/android/ 目录
  --target <arch>    指定 Android 构建目标 (例如 aarch64-linux-android, 默认主流 64 位 ARM)
  --debug            构建 Debug 版本的 APK (默认构建带有内置自动签名的 Release 版 APK)
  --deb              仅构建并打包 Debian / Ubuntu (.deb) 安装包到 release/desktop/ (仅支持 Linux，纯净无多余二进制)
  --windows          构建 Windows 桌面安装包 (nsis/msi，仅支持 Windows 环境或通过 Actions 打包)
  --mac, --darwin    构建 macOS 桌面安装包 (dmg，仅支持 macOS 环境或通过 Actions 打包)
  --no-bundle        仅编译独立 Release 可执行二进制，跳过所有打包步骤 (默认)
  --all-bundles      尝试编译所有 Tauri 支持的本地桌面安装包
  --no-bump          不自动递增版本号 (默认每次构建自动递增 patch 修订号)
  --clean            构建前清理历史 dist、target 与 release 缓存
  --help, -h         显示此帮助信息

示例:
  ./build.sh --apk                 # 编译 Android APK，输出到 release/android/
  ./build.sh --apk --debug         # 编译带调试信息的 Debug 版 APK 到 release/android/
  ./build.sh --deb                 # 仅打包 .deb 安装包到 release/desktop/ (纯净无多余文件)
  ./build.sh --windows             # 构建 Windows 桌面安装包 (在 Windows 环境下)
  ./build.sh --mac                 # 构建 macOS DMG 安装包 (在 macOS 环境下)
  ./build.sh                       # 默认编译桌面 release 二进制，输出到 release/desktop/
  ./build.sh --clean               # 先清理再编译
EOF
}

# 解析命令行参数
BUILD_MODE="default"
DO_CLEAN=0
DO_BUMP=1
ANDROID_TARGET=""
IS_DEBUG=0

while [ $# -gt 0 ]; do
  case "$1" in
    --apk|--android)
      BUILD_MODE="apk"
      shift
      ;;
    --target)
      ANDROID_TARGET="${2:-}"
      shift 2
      ;;
    --debug)
      IS_DEBUG=1
      shift
      ;;
    --deb)
      BUILD_MODE="deb"
      shift
      ;;
    --windows)
      BUILD_MODE="windows"
      shift
      ;;
    --mac|--darwin)
      BUILD_MODE="mac"
      shift
      ;;
    --no-bundle)
      BUILD_MODE="no-bundle"
      shift
      ;;
    --all-bundles)
      BUILD_MODE="all-bundles"
      shift
      ;;
    --no-bump)
      DO_BUMP=0
      shift
      ;;
    --clean)
      DO_CLEAN=1
      shift
      ;;
    -h|--help)
      show_help
      exit 0
      ;;
    *)
      log_error "未知参数: $1"
      show_help
      exit 1
      ;;
  esac
done

# ------------------------------------------------------------------------------
# 0. 版本号自动递增 (默认每次构建自动递增 Patch 修订号)
# ------------------------------------------------------------------------------
if [ "$DO_BUMP" -eq 1 ]; then
  major=$(echo "$APP_VERSION" | cut -d. -f1)
  minor=$(echo "$APP_VERSION" | cut -d. -f2)
  patch=$(echo "$APP_VERSION" | cut -d. -f3)
  patch=$((patch + 1))
  NEW_VERSION="${major}.${minor}.${patch}"

  log_info "自动递增构建版本号: ${APP_VERSION} -> ${NEW_VERSION}"

  # 同步更新 package.json
  if [ -f "${SCRIPT_DIR}/package.json" ]; then
    sed -i -E 's/"version"[[:space:]]*:[[:space:]]*"[^"]+"/"version": "'"${NEW_VERSION}"'"/' "${SCRIPT_DIR}/package.json"
  fi
  # 同步更新 tauri.conf.json
  if [ -f "${SCRIPT_DIR}/src-tauri/tauri.conf.json" ]; then
    sed -i -E 's/"version"[[:space:]]*:[[:space:]]*"[^"]+"/"version": "'"${NEW_VERSION}"'"/' "${SCRIPT_DIR}/src-tauri/tauri.conf.json"
  fi
  # 同步更新 Cargo.toml
  if [ -f "${SCRIPT_DIR}/src-tauri/Cargo.toml" ]; then
    sed -i -E '0,/^version[[:space:]]*=[[:space:]]*"[^"]+"/s/^version[[:space:]]*=[[:space:]]*"[^"]+"/version = "'"${NEW_VERSION}"'"/' "${SCRIPT_DIR}/src-tauri/Cargo.toml"
  fi

  APP_VERSION="${NEW_VERSION}"
fi

# ------------------------------------------------------------------------------
# 1. 自动环境检测与补全 (Cargo / Rustup / pnpm / Node)
# ------------------------------------------------------------------------------

# 检测 Cargo / Rust
if ! command -v cargo &>/dev/null; then
  for candidate in \
    "${HOME}/.cargo/bin" \
    "${AI_ORIGINAL_HOME:-}/.cargo/bin" \
    "/usr/local/cargo/bin" \
    "/root/.cargo/bin"; do
    if [ -n "$candidate" ] && [ -x "$candidate/cargo" ]; then
      export PATH="${candidate}:${PATH}"
      break
    fi
  done
fi

# 检测 RUSTUP_HOME (查找包含有效 toolchains 的目录)
if [ -z "${RUSTUP_HOME:-}" ] || [ ! -d "${RUSTUP_HOME}/toolchains" ] || [ -z "$(ls -A "${RUSTUP_HOME}/toolchains" 2>/dev/null)" ]; then
  for r_candidate in \
    "${HOME}/.rustup" \
    "${AI_ORIGINAL_HOME:-}/.rustup" \
    "/home/$(id -un 2>/dev/null || echo '')/.rustup" \
    "/usr/local/rustup"; do
    if [ -n "$r_candidate" ] && [ -d "$r_candidate/toolchains" ] && [ -n "$(ls -A "$r_candidate/toolchains" 2>/dev/null)" ]; then
      export RUSTUP_HOME="${r_candidate}"
      break
    fi
  done
fi

# 检测 CARGO_HOME
if [ -z "${CARGO_HOME:-}" ]; then
  for c_candidate in \
    "${HOME}/.cargo" \
    "${AI_ORIGINAL_HOME:-}/.cargo" \
    "/home/$(id -un 2>/dev/null || echo '')/.cargo" \
    "/usr/local/cargo"; do
    if [ -n "$c_candidate" ] && [ -d "$c_candidate" ]; then
      export CARGO_HOME="${c_candidate}"
      break
    fi
  done
fi

# 检测 pnpm
if ! command -v pnpm &>/dev/null; then
  for p_candidate in \
    "${PNPM_HOME:-}" \
    "${HOME}/.local/share/pnpm" \
    "${AI_ORIGINAL_HOME:-}/.local/share/pnpm" \
    "${HOME}/.nvm/versions/node/$(node -v 2>/dev/null || echo '')/bin"; do
    if [ -n "$p_candidate" ] && [ -x "$p_candidate/pnpm" ]; then
      export PATH="${p_candidate}:${PATH}"
      break
    fi
  done
fi

# 检查依赖工具
MISSING_TOOLS=()
command -v pnpm &>/dev/null || MISSING_TOOLS+=("pnpm")
command -v cargo &>/dev/null || MISSING_TOOLS+=("cargo")
command -v rustc &>/dev/null || MISSING_TOOLS+=("rustc")

if [ ${#MISSING_TOOLS[@]} -ne 0 ]; then
  log_error "缺少必要构建工具: ${MISSING_TOOLS[*]}"
  echo "请确保已安装以下依赖:"
  echo "  - Rust 工具链 (cargo & rustc): https://rustup.rs"
  echo "  - Node.js 及 pnpm 包管理器: https://pnpm.io"
  exit 1
fi

# 如果是 Android APK 构建，额外检查并配置 Android 工具链
if [ "$BUILD_MODE" = "apk" ]; then
  # 检查 Java
  if ! command -v java &>/dev/null; then
    log_error "未检测到 Java 运行环境 (java)。Android 构建需要 JDK 17+。"
    echo "请安装 JDK 17，例如: sudo apt install openjdk-17-jdk"
    exit 1
  fi

  # 检测并补全 ANDROID_HOME
  if [ -z "${ANDROID_HOME:-}" ]; then
    for candidate in \
      "${HOME}/Android/Sdk" \
      "${HOME}/android-sdk" \
      "/usr/lib/android-sdk" \
      "/opt/android-sdk"; do
      if [ -d "$candidate" ]; then
        export ANDROID_HOME="$candidate"
        log_info "自动定位 Android SDK: ${ANDROID_HOME}"
        break
      fi
    done
  fi

  if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "${ANDROID_HOME}" ]; then
    log_error "未检测到 Android SDK！"
    echo "请配置 ANDROID_HOME 环境变量，例如:"
    echo "  export ANDROID_HOME=\$HOME/Android/Sdk"
    exit 1
  fi

  # 检测并补全 NDK_HOME
  if [ -z "${NDK_HOME:-}" ]; then
    if [ -d "${ANDROID_HOME}/ndk" ]; then
      LATEST_NDK="$(ls -d "${ANDROID_HOME}/ndk"/* 2>/dev/null | sort -V | tail -n 1 || true)"
      if [ -n "$LATEST_NDK" ] && [ -d "$LATEST_NDK" ]; then
        export NDK_HOME="$LATEST_NDK"
        log_info "自动定位 Android NDK: ${NDK_HOME}"
      fi
    fi
  fi

  if [ -z "${NDK_HOME:-}" ] || [ ! -d "${NDK_HOME}" ]; then
    log_error "未检测到 Android NDK！"
    echo "请在 Android SDK 中安装 NDK (推荐 26.x)，或设置 NDK_HOME 环境变量:"
    echo "  export NDK_HOME=\$ANDROID_HOME/ndk/26.1.10909125"
    exit 1
  fi

  # 规范化 Android 目标架构 (Tauri 接受: aarch64, armv7, x86_64, i686)
  case "${ANDROID_TARGET:-}" in
    aarch64|aarch64-linux-android|"")
      TAURI_TARGET="aarch64"
      RUST_TARGET="aarch64-linux-android"
      ;;
    armv7|armv7-linux-androideabi)
      TAURI_TARGET="armv7"
      RUST_TARGET="armv7-linux-androideabi"
      ;;
    x86_64|x86_64-linux-android)
      TAURI_TARGET="x86_64"
      RUST_TARGET="x86_64-linux-android"
      ;;
    i686|i686-linux-android)
      TAURI_TARGET="i686"
      RUST_TARGET="i686-linux-android"
      ;;
    all)
      TAURI_TARGET=""
      RUST_TARGET="aarch64-linux-android"
      ;;
    *)
      TAURI_TARGET="${ANDROID_TARGET}"
      RUST_TARGET="${ANDROID_TARGET}"
      ;;
  esac

  # 检查 Rust target，若未安装则自动安装
  if [ -n "$RUST_TARGET" ] && ! rustup target list --installed | grep -q "^${RUST_TARGET}$"; then
    log_info "正在为 rustup 安装目标架构: ${RUST_TARGET}..."
    rustup target add "${RUST_TARGET}" || true
  fi
fi

# ------------------------------------------------------------------------------
# 2. 操作系统与 CPU 架构自动探测
# ------------------------------------------------------------------------------

RAW_OS="$(uname -s)"
RAW_ARCH="$(uname -m)"

case "$RAW_OS" in
  Linux*)               OS="linux" ;;
  Darwin*)              OS="darwin" ;;
  MINGW*|MSYS*|CYGWIN*) OS="windows" ;;
  *)                    OS="$(echo "$RAW_OS" | tr '[:upper:]' '[:lower:]')" ;;
esac

case "$RAW_ARCH" in
  x86_64|amd64) ARCH="x64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  armv7l|armhf)  ARCH="armv7" ;;
  i386|i686)     ARCH="x86" ;;
  *)             ARCH="$(echo "$RAW_ARCH" | tr '[:upper:]' '[:lower:]')" ;;
esac

if [ "$BUILD_MODE" = "apk" ]; then
  PLATFORM="android"
  TARGET_NAME="android"
  RELEASE_DIR="${SCRIPT_DIR}/release/android"
else
  PLATFORM="desktop"
  TARGET_NAME="${OS}_${ARCH}"
  RELEASE_DIR="${SCRIPT_DIR}/release/desktop"
fi

echo -e "${BOLD}${CYAN}======================================================${NC}"
echo -e "${BOLD}${CYAN}            Remora Release Builder                    ${NC}"
echo -e "${BOLD}${CYAN}======================================================${NC}"
log_info "宿主平台: ${BOLD}${RAW_OS} (${RAW_ARCH})${NC}"
log_info "目标标识: ${BOLD}${TARGET_NAME}${NC}"
log_info "发布目录: ${BOLD}${RELEASE_DIR}${NC}"
log_info "构建模式: ${BOLD}${BUILD_MODE}${NC}"
if [ "$BUILD_MODE" = "apk" ]; then
  log_info "Android 架构: ${BOLD}${ANDROID_TARGET}${NC}"
  log_info "Android SDK: ${ANDROID_HOME}"
  log_info "Android NDK: ${NDK_HOME}"
fi
log_info "Rust 版本: $(rustc --version)"
log_info "Cargo 版本: $(cargo --version)"
log_info "pnpm 版本: $(pnpm --version)"
echo ""

# ------------------------------------------------------------------------------
# 3. 清理缓存 (如果指定 --clean)
# ------------------------------------------------------------------------------

if [ "$DO_CLEAN" -eq 1 ]; then
  log_info "正在清理历史构建与发布目录..."
  rm -rf dist "${RELEASE_DIR}" "${SCRIPT_DIR}/src-tauri/target/release/bundle"
  if [ "$BUILD_MODE" = "apk" ]; then
    rm -rf "${SCRIPT_DIR}/release/remora-"*.apk "${SCRIPT_DIR}/src-tauri/gen/android/app/build/outputs/apk"
  fi
  cargo clean --manifest-path src-tauri/Cargo.toml
  log_success "清理完成"
fi

# 检查 node_modules
if [ ! -d "node_modules" ]; then
  log_info "未检测到 node_modules，正在执行 pnpm install..."
  pnpm install
fi

# ------------------------------------------------------------------------------
# 4. 执行构建
# ------------------------------------------------------------------------------

# Android APK 构建独立分支
if [ "$BUILD_MODE" = "apk" ]; then
  log_info "开始构建 Remora Android APK..."
  if [ -n "${ANDROID_KEYSTORE_PASSWORD:-}" ] && [ -n "${ANDROID_KEY_ALIAS:-}" ]; then
    log_info "检测到 Android Release 签名配置 (${ANDROID_KEY_ALIAS})，已启用一致性签名构建 (免卸载无缝更新)"
  fi

  TAURI_ANDROID_ARGS=("android" "build" "--apk")
  if [ -n "${TAURI_TARGET:-}" ]; then
    TAURI_ANDROID_ARGS+=("--target" "${TAURI_TARGET}")
  fi
  if [ "$IS_DEBUG" -eq 1 ]; then
    TAURI_ANDROID_ARGS+=("--debug")
  fi

  # 确保 Android 图标资源已同步到原生工程
  if [ -d "${SCRIPT_DIR}/src-tauri/icons/android" ] && [ -d "${SCRIPT_DIR}/src-tauri/gen/android/app/src/main/res" ]; then
    log_info "同步 Android 原生应用图标与自适应资源..."
    rm -f "${SCRIPT_DIR}/src-tauri/gen/android/app/src/main/res/drawable/ic_launcher_background.xml" \
          "${SCRIPT_DIR}/src-tauri/gen/android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml" 2>/dev/null || true
    cp -rf "${SCRIPT_DIR}/src-tauri/icons/android/"* "${SCRIPT_DIR}/src-tauri/gen/android/app/src/main/res/"
  fi

  log_info "执行构建命令: pnpm tauri ${TAURI_ANDROID_ARGS[*]}"
  pnpm tauri "${TAURI_ANDROID_ARGS[@]}"

  # ----------------------------------------------------------------------------
  # 5. 归档 Android APK 产物至 release/android/
  # ----------------------------------------------------------------------------
  log_info "正在整理 Android APK 构建产物..."
  APK_SRC_DIR="${SCRIPT_DIR}/src-tauri/gen/android/app/build/outputs/apk"
  mkdir -p "${RELEASE_DIR}"
  # 清理 release/android/ 下历史旧版本 APK，避免无限堆积
  rm -f "${RELEASE_DIR}"/*.apk "${RELEASE_DIR}/SHA256SUMS.txt" 2>/dev/null || true

  FOUND_COUNT=0
  while IFS= read -r apk; do
    [ -z "$apk" ] && continue
    FOUND_COUNT=$((FOUND_COUNT + 1))
    raw_name="$(basename "$apk")"
    stem="${raw_name%.apk}"
    clean_stem="${stem#app-}"
    # 格式规范: remora-universal-release-v0.1.0.apk
    versioned_name="remora-${clean_stem}-v${APP_VERSION}.apk"

    # 归档到 release/android/ 专属目录 (仅保留单一标准版本命名，杜绝重复多份拷贝)
    cp -f "$apk" "${RELEASE_DIR}/${versioned_name}"
    log_success "已归档: release/android/${versioned_name}"
  done < <(find "${APK_SRC_DIR}" -type f -name "*.apk" 2>/dev/null || true)

  if [ "$FOUND_COUNT" -eq 0 ]; then
    log_error "未在 ${APK_SRC_DIR} 中找到生成的 APK 文件！"
    exit 1
  fi

  # 为 APK 生成 SHA-256 校验和文件
  (
    cd "${RELEASE_DIR}"
    rm -f SHA256SUMS.txt
    if command -v sha256sum &>/dev/null; then
      sha256sum *.apk > SHA256SUMS.txt 2>/dev/null || true
    elif command -v shasum &>/dev/null; then
      shasum -a 256 *.apk > SHA256SUMS.txt 2>/dev/null || true
    fi
  )

  echo ""
  echo -e "${BOLD}${GREEN}======================================================${NC}"
  echo -e "${BOLD}${GREEN}         Android APK Build Succeeded!                 ${NC}"
  echo -e "${BOLD}${GREEN}======================================================${NC}"
  log_success "所有 Android APK 已成功生成并归档至发布目录: ${BOLD}${RELEASE_DIR}${NC}"
  echo ""
  echo -e "${BOLD}产物清单 (${RELEASE_DIR}):${NC}"
  if command -v ls &>/dev/null; then
    ls -lh "${RELEASE_DIR}"
  fi
  echo ""
  echo -e "${BOLD}手机安装说明:${NC}"
  echo -e "  将上述 ${CYAN}release/android/remora-*-v${APP_VERSION}.apk${NC} 传输到安卓手机，直接点击即可安装运行！"
  echo ""
  exit 0
fi

log_info "开始构建 Remora..."

TAURI_ARGS=()

case "$BUILD_MODE" in
  deb)
    if [ "$OS" != "linux" ]; then
      log_warn "当前操作系统为 ${OS}，--deb 仅在 Linux 上生效，降级为普通 release 构建"
      TAURI_ARGS+=("--no-bundle")
    else
      # 构建前清理历史 deb bundle 目录，确保仅产生当前版本 deb
      rm -rf "${SCRIPT_DIR}/src-tauri/target/release/bundle/deb"
      TAURI_ARGS+=("--bundles" "deb")
    fi
    ;;
  windows)
    if [ "$OS" != "windows" ]; then
      log_error "Tauri 2 桌面端要求在 Windows 原生环境中打包（依赖 WebView2 运行时及 MSVC/NSIS 工具），无法在 ${RAW_OS} 宿主机进行交叉打包。"
      echo ""
      log_info "推荐解决方案:"
      log_info "  1. GitHub Actions 全矩阵云打包: 进入仓库 Actions 页面手动触发 'Release Remora' 工作流，自动一键打包 deb, apk, mac (dmg), windows (exe/msi)。"
      log_info "  2. Windows 本地打包: 在 Windows 物理机/虚拟机中打开 PowerShell 执行: .\\\\build.ps1"
      log_info "  3. Windows Git Bash: 在 Windows Git Bash 中执行: ./build.sh --windows"
      exit 1
    else
      rm -rf "${SCRIPT_DIR}/src-tauri/target/release/bundle/nsis" "${SCRIPT_DIR}/src-tauri/target/release/bundle/msi"
      TAURI_ARGS+=("--bundles" "nsis,msi")
    fi
    ;;
  mac|darwin)
    if [ "$OS" != "darwin" ]; then
      log_error "Tauri 2 桌面端要求在 macOS 原生环境中打包（受 Apple SDK 专有授权及 Cocoa/WebKit 运行时约束），无法在 ${RAW_OS} 宿主机进行交叉打包。"
      echo ""
      log_info "推荐解决方案:"
      log_info "  1. GitHub Actions 全矩阵云打包: 进入仓库 Actions 页面手动触发 'Release Remora' 工作流，自动一键打包 deb, apk, mac (dmg), windows (exe/msi)。"
      log_info "  2. macOS 本地打包: 在 Mac 电脑终端中执行: ./build.sh --mac"
      exit 1
    else
      rm -rf "${SCRIPT_DIR}/src-tauri/target/release/bundle/dmg"
      TAURI_ARGS+=("--bundles" "dmg")
    fi
    ;;
  all-bundles)
    # 不传 --no-bundle，让 tauri 按照配置打包全部支持的 targets
    ;;
  no-bundle|default|*)
    # 默认快速 release 构建，仅编译独立二进制，跳过打包
    TAURI_ARGS+=("--no-bundle")
    ;;
esac

# 检测并设置 Tauri 签名密钥
KEY_CANDIDATE="${HOME}/.tauri/remora.key"
if [ ! -f "${KEY_CANDIDATE}" ] && [ -f "/home/sean/.tauri/remora.key" ]; then
  KEY_CANDIDATE="/home/sean/.tauri/remora.key"
fi

if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  log_info "已载入环境变量中的 Tauri Updater 签名密钥"
elif [ -f "${KEY_CANDIDATE}" ]; then
  export TAURI_SIGNING_PRIVATE_KEY="$(cat "${KEY_CANDIDATE}")"
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
  log_info "已载入 Tauri Updater 签名密钥: ${KEY_CANDIDATE}"
else
  TAURI_ARGS+=("--no-sign")
fi

# 执行 Tauri Release 构建
pnpm tauri build "${TAURI_ARGS[@]}"

# ------------------------------------------------------------------------------
# 5. 归档桌面端产物至 release/desktop/
# ------------------------------------------------------------------------------

log_info "正在整理桌面端构建产物到 ${RELEASE_DIR}..."
mkdir -p "${RELEASE_DIR}"

# 彻底清理可能残留的嵌套重复目录 (如 release/desktop/linux_x64)
rm -rf "${RELEASE_DIR}/${TARGET_NAME}" 2>/dev/null || true

BIN_NAME="remora"
if [ "$OS" = "windows" ]; then
  BIN_NAME="remora.exe"
fi

TARGET_BIN="${SCRIPT_DIR}/src-tauri/target/release/${BIN_NAME}"
BUNDLE_DIR="${SCRIPT_DIR}/src-tauri/target/release/bundle"

case "$BUILD_MODE" in
  deb)
    # --------------------------------------------------------------------------
    # 用户明确指定 --deb：仅归档当前版本的 deb 安装包 (及签名)，严禁复制未打包二进制
    # --------------------------------------------------------------------------
    # 清理 release/desktop 下的历史包与二进制残留，确保输出纯净
    rm -f "${RELEASE_DIR}"/*.deb "${RELEASE_DIR}"/*.sig "${RELEASE_DIR}"/remora* "${RELEASE_DIR}"/*.AppImage 2>/dev/null || true

    DEB_FOUND=0
    if [ -d "${BUNDLE_DIR}/deb" ]; then
      # 优先精确匹配当前构建版本号的 deb 与 sig
      while IFS= read -r deb_file; do
        [ -z "$deb_file" ] && continue
        DEB_FOUND=1
        cp -f "$deb_file" "${RELEASE_DIR}/"
        log_success "已归档 DEB 安装包: ${RELEASE_DIR}/$(basename "$deb_file")"
      done < <(find "${BUNDLE_DIR}/deb" -maxdepth 1 \( -name "*${APP_VERSION}*.deb" -o -name "*${APP_VERSION}*.sig" \) 2>/dev/null || true)

      # 兜底：如果未匹配到版本号，则归档最新的 deb
      if [ "$DEB_FOUND" -eq 0 ]; then
        while IFS= read -r deb_file; do
          [ -z "$deb_file" ] && continue
          DEB_FOUND=1
          cp -f "$deb_file" "${RELEASE_DIR}/"
          log_success "已归档 DEB 安装包: ${RELEASE_DIR}/$(basename "$deb_file")"
        done < <(find "${BUNDLE_DIR}/deb" -maxdepth 1 \( -name "*.deb" -o -name "*.sig" \) 2>/dev/null || true)
      fi
    fi

    if [ "$DEB_FOUND" -eq 0 ]; then
      log_error "未在 ${BUNDLE_DIR}/deb 中找到生成的 deb 文件！"
      exit 1
    fi
    ;;

  windows)
    # 仅归档 Windows 安装包 (nsis/msi/sig)
    rm -f "${RELEASE_DIR}"/*.exe "${RELEASE_DIR}"/*.msi "${RELEASE_DIR}"/*.sig 2>/dev/null || true
    if [ -d "${BUNDLE_DIR}/nsis" ]; then
      find "${BUNDLE_DIR}/nsis" -maxdepth 1 \( -name "*.exe" -o -name "*.sig" \) -exec cp -f {} "${RELEASE_DIR}/" \;
    fi
    if [ -d "${BUNDLE_DIR}/msi" ]; then
      find "${BUNDLE_DIR}/msi" -maxdepth 1 \( -name "*.msi" -o -name "*.sig" \) -exec cp -f {} "${RELEASE_DIR}/" \;
    fi
    ;;

  mac|darwin)
    # 仅归档 macOS DMG 安装包
    rm -f "${RELEASE_DIR}"/*.dmg "${RELEASE_DIR}"/*.sig 2>/dev/null || true
    if [ -d "${BUNDLE_DIR}/dmg" ]; then
      find "${BUNDLE_DIR}/dmg" -maxdepth 1 \( -name "*.dmg" -o -name "*.sig" \) -exec cp -f {} "${RELEASE_DIR}/" \;
    fi
    ;;

  all-bundles)
    # 打包所有 bundle 并保留主程序
    if [ -f "$TARGET_BIN" ]; then
      cp -f "${TARGET_BIN}" "${RELEASE_DIR}/${BIN_NAME}"
      chmod +x "${RELEASE_DIR}/${BIN_NAME}"
      VERSIONED_BIN="remora-${TARGET_NAME}-v${APP_VERSION}"
      [ "$OS" = "windows" ] && VERSIONED_BIN="${VERSIONED_BIN}.exe"
      (cd "${RELEASE_DIR}" && ln -sf "${BIN_NAME}" "${VERSIONED_BIN}")
    fi
    if [ -d "${BUNDLE_DIR}/deb" ]; then
      find "${BUNDLE_DIR}/deb" -maxdepth 1 \( -name "*${APP_VERSION}*.deb" -o -name "*${APP_VERSION}*.sig" \) -exec cp -f {} "${RELEASE_DIR}/" \;
    fi
    if [ -d "${BUNDLE_DIR}/appimage" ]; then
      find "${BUNDLE_DIR}/appimage" -maxdepth 1 \( -name "*${APP_VERSION}*.AppImage" -o -name "*${APP_VERSION}*.sig" \) -exec cp -f {} "${RELEASE_DIR}/" \;
    fi
    if [ -d "${BUNDLE_DIR}/rpm" ]; then
      find "${BUNDLE_DIR}/rpm" -maxdepth 1 \( -name "*${APP_VERSION}*.rpm" -o -name "*${APP_VERSION}*.sig" \) -exec cp -f {} "${RELEASE_DIR}/" \;
    fi
    ;;

  no-bundle|default|*)
    # 仅归档独立 Release 二进制可执行文件
    if [ ! -f "$TARGET_BIN" ]; then
      log_error "未找到编译生成的二进制文件: ${TARGET_BIN}"
      exit 1
    fi
    # 清理 release/desktop 下历史旧二进制与旧包
    rm -f "${RELEASE_DIR}"/remora* "${RELEASE_DIR}"/*.deb "${RELEASE_DIR}"/*.AppImage 2>/dev/null || true

    cp -f "${TARGET_BIN}" "${RELEASE_DIR}/${BIN_NAME}"
    chmod +x "${RELEASE_DIR}/${BIN_NAME}"
    log_success "已归档主程序: ${RELEASE_DIR}/${BIN_NAME}"

    VERSIONED_BIN="remora-${TARGET_NAME}-v${APP_VERSION}"
    [ "$OS" = "windows" ] && VERSIONED_BIN="${VERSIONED_BIN}.exe"
    # 使用软链接指向主程序，避免占用两倍 30MB 磁盘空间
    (cd "${RELEASE_DIR}" && ln -sf "${BIN_NAME}" "${VERSIONED_BIN}")
    log_success "已创建带版本号链接: ${RELEASE_DIR}/${VERSIONED_BIN} -> ${BIN_NAME}"
    ;;
esac

# 生成 SHA-256 校验和文件 (仅对 release 顶层普通文件生成，忽略子目录)
(
  cd "${RELEASE_DIR}"
  rm -f SHA256SUMS.txt
  if command -v sha256sum &>/dev/null; then
    find . -maxdepth 1 -type f ! -name "SHA256SUMS.txt" -printf "%P\n" | sort | xargs -r sha256sum > SHA256SUMS.txt 2>/dev/null || true
  elif command -v shasum &>/dev/null; then
    find . -maxdepth 1 -type f ! -name "SHA256SUMS.txt" -printf "%P\n" | sort | xargs -r shasum -a 256 > SHA256SUMS.txt 2>/dev/null || true
  fi
)

# 保持对旧路径 release/${TARGET_NAME} 的软链接兼容 (例如: release/linux_x64 -> desktop)
if [ ! -d "${SCRIPT_DIR}/release/${TARGET_NAME}" ] || [ -L "${SCRIPT_DIR}/release/${TARGET_NAME}" ]; then
  rm -f "${SCRIPT_DIR}/release/${TARGET_NAME}"
  ln -sf "desktop" "${SCRIPT_DIR}/release/${TARGET_NAME}"
fi

# ------------------------------------------------------------------------------
# 6. 输出构建完成汇总报告
# ------------------------------------------------------------------------------

echo ""
echo -e "${BOLD}${GREEN}======================================================${NC}"
echo -e "${BOLD}${GREEN}            Build Succeeded!                          ${NC}"
echo -e "${BOLD}${GREEN}======================================================${NC}"
log_success "桌面端构建产物已成功生成并存放到: ${BOLD}${RELEASE_DIR}${NC}"
echo ""
echo -e "${BOLD}产物清单 (${RELEASE_DIR}):${NC}"

if command -v ls &>/dev/null; then
  ls -lh "${RELEASE_DIR}"
fi

echo ""
if [ "$BUILD_MODE" = "deb" ]; then
  LATEST_DEB="$(find "${RELEASE_DIR}" -maxdepth 1 -name "*.deb" 2>/dev/null | head -n 1 || true)"
  if [ -n "$LATEST_DEB" ]; then
    echo -e "${BOLD}DEB 安装方式:${NC}"
    echo -e "  ${CYAN}sudo dpkg -i ${LATEST_DEB}${NC}"
    echo -e "  或: ${CYAN}sudo apt install ./${LATEST_DEB#${SCRIPT_DIR}/}${NC}"
  fi
elif [ -f "${RELEASE_DIR}/${BIN_NAME}" ]; then
  echo -e "${BOLD}直接运行方式:${NC}"
  echo -e "  ${CYAN}./release/desktop/${BIN_NAME}${NC}"
fi
echo ""
