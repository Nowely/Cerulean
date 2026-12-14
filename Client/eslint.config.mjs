// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'

export default withNuxt({
  rules: {
    // Pages, records and sections are id-keyed dictionaries in the store; deleting by id is the point
    '@typescript-eslint/no-dynamic-delete': 'off',
    // Catch dead component APIs and unregistered components automatically without extra tooling
    'vue/no-unused-properties': ['error', { groups: ['props'] }],
    'vue/no-unused-emit-declarations': 'error',
    'vue/no-unused-refs': 'error',
    'vue/no-undef-components': ['error', {
      ignorePatterns: ['^U[A-Z]', '^LazyU[A-Z]', '^Nuxt', '^ClientOnly$']
    }]
  }
})
