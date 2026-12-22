/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // Same surfaces and colours as the ship board (Gary 2026-12-22). The names are kept so every page follows:
        // "gold" is the action colour, now blue.
        vault: {
          gold: '#0a84ff',
          dark: '#2c2c2e',
          darker: '#2c2c2e',
          accent: '#0a84ff',
          surface: '#1c1c1e',
          border: '#38383a'
        },
        gray: { 200: '#e5e5ea', 300: '#d1d1d6', 400: '#a1a1a6', 500: '#8e8e93', 600: '#636366', 700: '#48484a', 800: '#2c2c2e' },
        green: { 400: '#30d158', 500: '#30d158' },
        emerald: { 400: '#30d158', 500: '#30d158' },
        red: { 400: '#ff6961', 500: '#ff453a' },
        yellow: { 400: '#ffd60a', 500: '#ffd60a' },
        amber: { 400: '#ffb340', 500: '#ff9f0a' },
        purple: { 400: '#bf5af2', 500: '#bf5af2' }
      },
      // Text on a blue button is white; blue text on black is a lighter blue so it stays readable.
      textColor: { vault: { gold: '#409cff', dark: '#ffffff' } },
      borderRadius: { md: '0.5rem', lg: '0.75rem', xl: '0.875rem' },
      fontFamily: {
        display: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Display"', '"Segoe UI Variable Display"', '"Segoe UI"', 'Roboto', 'Arial', 'sans-serif'],
        body: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Text"', '"Segoe UI Variable Text"', '"Segoe UI"', 'Roboto', 'Arial', 'sans-serif']
      }
    },
  },
  plugins: [],
}
