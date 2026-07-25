// 도메인 앱이 소비하는 Tailwind preset. tokens.ts에서 파생 — 앱 tailwind.config에서 presets: [axPreset]로 사용한다.
import { colors, fontFamily, fontSize } from "./tokens.js";

export const axPreset = {
  theme: {
    extend: {
      colors: {
        navy: colors.navy,
        blue: colors.blue,
        gray: colors.gray,
        status: colors.status,
      },
      fontFamily: {
        sans: [...fontFamily.sans],
      },
      fontSize: fontSize as unknown as Record<string, [string, { lineHeight: string }]>,
    },
  },
};

export default axPreset;
