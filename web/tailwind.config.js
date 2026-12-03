import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

/** EduOS design tokens: see docs/DESIGN-SYSTEM.md */
export default {
  content: [here + 'index.html', here + 'src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Manrope', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
      colors: {
        // Action colour. EduOS Electric Blue by default; a school may set its own.
        brand: {
          DEFAULT: 'rgb(var(--brand) / <alpha-value>)',
          soft: 'rgb(var(--brand) / 0.08)',
        },
        navy: { DEFAULT: '#101B2D', 800: '#16233A', 700: '#1D2C47', 600: '#2A3B5C', 400: '#7A8BA8' },
        sky: { DEFAULT: '#60A5FA', soft: '#EAF3FF' },
        growth: { DEFAULT: '#16A34A', soft: '#EAF7EE' },
        ink: { DEFAULT: '#101B2D', soft: '#4B5870', faint: '#8A96AB' },
        surface: { DEFAULT: '#FFFFFF', sunken: '#F8FAFC', line: '#E4E9F1' },
        ok: '#16A34A',
        warn: '#D97706',
        bad: '#DC2626',
      },
      borderRadius: { card: '16px' },
      boxShadow: {
        card: '0 1px 2px rgba(16,27,45,.04), 0 2px 8px rgba(16,27,45,.04)',
        pop: '0 16px 40px -12px rgba(16,27,45,.28)',
        lift: '0 8px 24px -8px rgba(37,99,235,.35)',
      },
      transitionTimingFunction: { out: 'cubic-bezier(0.22,1,0.36,1)' },
      keyframes: {
        rise: { from: { opacity: '0', transform: 'translateY(24px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        fade: { from: { opacity: '0' }, to: { opacity: '1' } },
      },
      animation: {
        rise: 'rise 700ms cubic-bezier(0.22,1,0.36,1) both',
        fade: 'fade 500ms cubic-bezier(0.22,1,0.36,1) both',
      },
    },
  },
  plugins: [],
};
