import next from 'eslint-config-next'

const config = [
  ...next,
  {
    rules: {
      // Static export: next/image optimisation is unavailable, and our images are local blob/data URLs.
      '@next/next/no-img-element': 'off'
    }
  },
  { ignores: ['.next/**', 'out/**', 'next-env.d.ts'] }
]

export default config
