// 전사 표준 버튼. variant·size 외 시각 커스텀은 금지 — 일관된 One Platform 경험의 기본 단위.
import * as React from "react";
import { cn } from "../cn.js";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANT_CLS: Record<ButtonVariant, string> = {
  primary:
    "bg-blue-600 text-white hover:bg-blue-500 disabled:bg-gray-300 disabled:text-gray-500",
  secondary:
    "bg-white text-gray-700 border border-gray-300 hover:bg-gray-50 disabled:text-gray-400",
  ghost: "bg-transparent text-gray-600 hover:bg-gray-100 disabled:text-gray-400",
  danger:
    "bg-status-danger text-white hover:opacity-90 disabled:bg-gray-300 disabled:text-gray-500",
};

const SIZE_CLS: Record<ButtonSize, string> = {
  sm: "text-sm px-2.5 py-1 gap-1",
  md: "text-md px-3.5 py-1.5 gap-1.5",
  lg: "text-lg px-5 py-2 gap-2",
};

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  type = "button",
  ...rest
}: ButtonProps): React.ReactElement {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center rounded font-medium transition-colors",
        "focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500",
        "disabled:cursor-not-allowed",
        VARIANT_CLS[variant],
        SIZE_CLS[size],
        className,
      )}
      {...rest}
    />
  );
}
