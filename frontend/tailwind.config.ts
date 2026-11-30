import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#E9FBF8",
          100: "#C8F3EC",
          200: "#94E6D9",
          300: "#5BD3C1",
          400: "#27BDA8",
          500: "#13A897",
          600: "#0E9484",
          700: "#0C786C",
          800: "#0D5F57",
          900: "#0C4E48",
        },
        ink: {
          DEFAULT: "#0F1B3D",
          soft: "#334155",
          muted: "#64748B",
        },
      },
      fontFamily: {
        sans: ["Inter", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
      },
      boxShadow: {
        card: "0 1px 2px rgba(15,27,61,0.04), 0 4px 16px rgba(15,27,61,0.06)",
      },
      keyframes: {
        "slide-down": { from: { transform: "translate(-50%, -120%)", opacity: "0" }, to: { transform: "translate(-50%, 0)", opacity: "1" } },
        pulse2: { "0%,100%": { opacity: "1" }, "50%": { opacity: "0.35" } },
      },
      animation: {
        "slide-down": "slide-down 250ms ease-out",
        pulse2: "pulse2 1.4s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};

export default config;
