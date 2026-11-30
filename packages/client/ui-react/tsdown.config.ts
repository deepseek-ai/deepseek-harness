import { clientBundle } from '../tsdown.client.ts'

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], {
  provides: {
    'react': 'src/client/react.ts',
    'react/jsx-runtime': 'src/client/react-jsx-runtime.ts',
    'react-dom': 'src/client/react-dom.ts',
    'react-dom/client': 'src/client/react-dom-client.ts',
    '@tanstack/react-virtual': 'src/client/react-virtual.ts',
  },
})
