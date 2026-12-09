import React, { useState } from "react";
import { X, Circle, Save, Check, PanelTopClose, Search, Columns2, WrapText, RefreshCw } from "lucide-react";
import { useEditorStore } from "../../stores/editorStore";
import { useLayoutStore } from "../../stores/layoutStore";
import { useConnectionStore } from "../../stores/connectionStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { getFileIcon } from "../../utils/fileIcons";
import { getTabKey } from "../../utils/editorCache";

export const EditorTabBar: React.FC = () => {
  const {
    tabs,
    activeTabKey,
    splitTabKey,
    setSplitTabKey,
    setActiveTab,
    closeTab,
    pinTab,
    reloadTab,
    saveActiveFile,
  } = useEditorStore();
  const { isMobile, setEditorOpen } = useLayoutStore();
  const { editorWordWrap, updateSettings } = useSettingsStore();
  const serverMetas = useConnectionStore((s) => s.serverMetas);
  const [isSavedRecently, setIsSavedRecently] = useState(false);

  if (tabs.length === 0) return null;

  const activeTab = tabs.find((t) => getTabKey(t.serverId, t.path) === activeTabKey);
  const distinctServers = new Set(tabs.map((t) => t.serverId)).size > 1;

  const handleSave = async () => {
    const success = await saveActiveFile();
    if (success) {
      setIsSavedRecently(true);
      setTimeout(() => setIsSavedRecently(false), 1500);
    }
  };

  return (
    <div className="h-9 bg-[#252526] border-b border-vscode-border/80 flex items-center justify-between select-none flex-shrink-0">
      <div className="flex items-center overflow-x-auto overflow-y-hidden scrollbar-none flex-1 h-full">
        {tabs.map((tab) => {
          const tabKey = getTabKey(tab.serverId, tab.path);
          const isActive = tabKey === activeTabKey;
          const srvName = serverMetas[tab.serverId]?.name;

          return (
            <div
              key={tabKey}
              onClick={() => setActiveTab(tab.path, tab.serverId)}
              onDoubleClick={() => {
                pinTab(tab.path, tab.serverId);
                if (tab.fileType !== "diff") {
                  void reloadTab(tab.path, tab.serverId, { force: true });
                }
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeTab(tab.path, tab.serverId);
                }
              }}
              title={
                srvName
                  ? `[${srvName}] ${tab.path}${tab.fileType !== "diff" ? " (双击从远程刷新)" : ""}`
                  : `${tab.path}${tab.fileType !== "diff" ? " (双击从远程刷新)" : ""}`
              }
              className={`group h-full flex items-center px-3 border-r border-vscode-border/50 cursor-pointer min-w-[120px] max-w-[220px] relative transition-colors ${
                isActive
                  ? "bg-vscode-bg text-vscode-textBright border-t-2 border-t-vscode-activityBarActive font-medium"
                  : "bg-[#2d2d2d] text-vscode-text hover:bg-vscode-bg/60 border-t-2 border-t-transparent"
              }`}
            >
              <span className="mr-2 flex items-center flex-shrink-0">
                {getFileIcon(tab.name, false, false)}
              </span>

              <span
                className={`truncate text-xs flex-1 min-w-0 ${
                  tab.isPreview ? "italic opacity-85" : ""
                }`}
              >
                {distinctServers && srvName ? `[${srvName}] ${tab.name}` : tab.name}
              </span>

              <div className="ml-2 w-4 h-4 flex items-center justify-center flex-shrink-0">
                {tab.isDirty ? (
                  <>
                    <Circle className="w-2 h-2 fill-current text-vscode-textBright group-hover:hidden" />
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(tab.path, tab.serverId);
                      }}
                      className="hidden group-hover:flex items-center justify-center p-0.5 rounded hover:bg-vscode-hover hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </>
                ) : (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.path, tab.serverId);
                    }}
                    className="opacity-0 group-hover:opacity-100 flex items-center justify-center p-0.5 rounded hover:bg-vscode-hover hover:text-white transition-opacity"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center px-2 flex-shrink-0 gap-1 border-l border-vscode-border/40">
        {activeTab && activeTab.fileType !== "diff" && (
          <button
            type="button"
            onClick={() => void reloadTab(activeTab.path, activeTab.serverId, { force: true })}
            title="从远程服务器刷新当前文件 (也可双击顶部标签)"
            className="p-1 rounded text-vscode-textMuted hover:text-vscode-textBright hover:bg-vscode-hover transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        )}

        {!isMobile && activeTab && (
          <button
            onClick={() => updateSettings({ editorWordWrap: !editorWordWrap })}
            title="切换自动折行 (Alt+Z)"
            className={`p-1 rounded transition-colors cursor-pointer ${
              editorWordWrap
                ? "text-sky-400 bg-vscode-hover"
                : "text-vscode-textMuted hover:text-vscode-textBright hover:bg-vscode-hover"
            }`}
          >
            <WrapText className="w-3.5 h-3.5" />
          </button>
        )}

        {!isMobile && activeTab && tabs.length >= 2 && (
          <button
            onClick={() => {
              if (splitTabKey) {
                setSplitTabKey(null);
              } else {
                const other = tabs.find(
                  (t) => getTabKey(t.serverId, t.path) !== activeTabKey
                );
                if (other) {
                  setSplitTabKey(getTabKey(other.serverId, other.path));
                }
              }
            }}
            title={splitTabKey ? "关闭右侧分屏编辑器" : "开启双栏对照分屏编辑"}
            className={`p-1 rounded transition-colors cursor-pointer ${
              splitTabKey
                ? "text-vscode-activityBarActive bg-vscode-hover"
                : "text-vscode-textMuted hover:text-vscode-textBright hover:bg-vscode-hover"
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
          </button>
        )}

        {activeTab &&
          (activeTab.fileType === "text" ||
            activeTab.fileType === "markdown" ||
            (activeTab.fileType === "csv" && activeTab.viewMode === "source") ||
            (activeTab.fileType === "image" && activeTab.viewMode === "source") ||
            !activeTab.fileType) && (
            <button
              onClick={() => window.dispatchEvent(new CustomEvent("remora:open-editor-search"))}
              title="在当前文件中搜索 (Ctrl+F)"
              className="px-2 py-1 rounded text-xs flex items-center gap-1 text-vscode-textBright bg-vscode-bg/70 hover:bg-vscode-activityBarActive hover:text-white border border-vscode-border/70 transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-sky-400 group-hover:text-white" />
              {!isMobile && <span className="text-[11px]">查找</span>}
            </button>
          )}

        {activeTab && (activeTab.fileType !== "image" || activeTab.viewMode === "source") && (
          <button
            onClick={handleSave}
            title={activeTab.isDirty ? "Save file (Ctrl+S)" : "File is saved"}
            disabled={!activeTab.isDirty && !isSavedRecently}
            className={`px-2 py-1 rounded text-xs flex items-center gap-1 transition-all ${
              isSavedRecently
                ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40"
                : activeTab.isDirty
                ? "bg-vscode-activityBarActive text-white hover:brightness-110 font-medium shadow-xs"
                : "text-vscode-textMuted/50 opacity-60 cursor-default"
            }`}
          >
            {isSavedRecently ? (
              <>
                <Check className="w-3 h-3" />
                <span className="text-[10px]">Saved</span>
              </>
            ) : (
              <>
                <Save className="w-3 h-3" />
                {isMobile && <span className="text-[10px]">保存</span>}
              </>
            )}
          </button>
        )}

        {!isMobile && (
          <button
            onClick={() => setEditorOpen(false)}
            title="关闭/收起文件展示 (Hide File View)"
            className="p-1 rounded text-vscode-textMuted hover:text-vscode-textBright hover:bg-vscode-hover transition-colors cursor-pointer"
          >
            <PanelTopClose className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
