import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

// ожидание элемента (`findBy…`, `waitFor`): 1 с по умолчанию на загруженной машине мало
configure({ asyncUtilTimeout: 10_000 })

afterEach(() => cleanup())
