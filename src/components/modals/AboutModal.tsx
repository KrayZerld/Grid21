import React, { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Check, Globe, Mail, X } from "lucide-react";
import avatarImg from "../../assets/avatar.jpg";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { Tooltip } from "../common/Tooltip";

const HOMEPAGE_URL = "https://krayzerld.github.io/";
const CONTACT_EMAIL = "Kray7erld@gmail.com";

export const AboutModal: React.FC = () => {
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [version, setVersion] = useState<string>(__APP_VERSION__);
  const [copiedKey, setCopiedKey] = useState<"homepage" | "email" | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    getVersion()
      .then((v) => {
        if (alive && v) setVersion(v);
      })
      .catch(() => {
        // 非 Tauri 预览环境静默沿用编译期注入的版本号
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveModal(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [setActiveModal]);

  const copyText = async (
    key: "homepage" | "email",
    text: string,
    successMsg: string
  ) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopiedKey(key);
      pushToast("success", successMsg);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      pushToast("error", "复制失败");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setActiveModal(null);
      }}
    >
      <div
        className="w-full max-w-sm rounded-2xl border shadow-2xl overflow-hidden flex flex-col"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--grid-line)",
        }}
      >
        {/* 顶栏：对齐多表关联弹框风格 */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <h2 className="text-[15px] font-semibold">关于</h2>
          <button
            type="button"
            onClick={() => setActiveModal(null)}
            aria-label="关闭关于弹框"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体：极简居中卡片 */}
        <div className="px-6 py-7 flex flex-col items-center text-center gap-4 text-[13px]">
          {/* Avatar + 署名 */}
          <div className="flex flex-col items-center gap-2.5">
            <img
              src={avatarImg}
              alt="KrayZerld & Geminyan"
              className="w-20 h-20 rounded-full object-cover shadow-md border-2 select-none"
              style={{ borderColor: "var(--md-outline-variant)" }}
              draggable={false}
            />
            <div
              className="text-[13px] font-medium tracking-wide"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              KrayZerld &amp; Geminyan
            </div>
          </div>

          {/* Grid21 + 当前版本号 + License */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="flex items-center justify-center gap-2">
              <span
                className="text-[18px] font-semibold tracking-tight"
                style={{ color: "var(--md-on-surface)" }}
              >
                Grid21
              </span>
              <span
                className="px-2 py-0.5 rounded-full text-[11px] font-mono font-medium"
                style={{
                  backgroundColor: "var(--md-primary-container)",
                  color: "var(--md-on-primary-container)",
                }}
              >
                v{version}
              </span>
            </div>
            <div
              className="text-xs opacity-70"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              License &nbsp;Apache 2.0
            </div>
          </div>

          {/* 主页 & 邮箱圆形纯图标按钮 */}
          <div className="flex items-center justify-center gap-3 pt-1">
            <Tooltip
              label={
                copiedKey === "homepage"
                  ? "已复制主页地址"
                  : `主页：${HOMEPAGE_URL}（点击复制）`
              }
              side="top"
            >
              <button
                type="button"
                aria-label="复制主页地址"
                onClick={() =>
                  void copyText("homepage", HOMEPAGE_URL, "已复制主页地址")
                }
                className="inline-flex items-center justify-center w-9 h-9 rounded-full border transition-colors cursor-pointer hover:bg-[var(--md-surface-container-highest)] active:scale-[0.96]"
                style={{
                  backgroundColor: "var(--md-surface-container-high)",
                  borderColor: "var(--grid-line)",
                  color: "var(--md-on-surface)",
                }}
              >
                {copiedKey === "homepage" ? (
                  <Check
                    className="w-4 h-4"
                    style={{ color: "var(--md-primary)" }}
                  />
                ) : (
                  <Globe className="w-4 h-4" />
                )}
              </button>
            </Tooltip>

            <Tooltip
              label={
                copiedKey === "email"
                  ? "已复制邮箱地址"
                  : `邮箱：${CONTACT_EMAIL}（点击复制）`
              }
              side="top"
            >
              <button
                type="button"
                aria-label="复制邮箱地址"
                onClick={() =>
                  void copyText("email", CONTACT_EMAIL, "已复制邮箱地址")
                }
                className="inline-flex items-center justify-center w-9 h-9 rounded-full border transition-colors cursor-pointer hover:bg-[var(--md-surface-container-highest)] active:scale-[0.96]"
                style={{
                  backgroundColor: "var(--md-surface-container-high)",
                  borderColor: "var(--grid-line)",
                  color: "var(--md-on-surface)",
                }}
              >
                {copiedKey === "email" ? (
                  <Check
                    className="w-4 h-4"
                    style={{ color: "var(--md-primary)" }}
                  />
                ) : (
                  <Mail className="w-4 h-4" />
                )}
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  );
};
