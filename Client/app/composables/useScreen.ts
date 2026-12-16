// Mobile first (computer delta, item 24): from 900px the computer's two columns, Главная on the left beside the open page;
// from 1200px the left column is 390 and the page sits in a 752 column, as drawn. Under 900 it is the phone
import { createSharedComposable, useMediaQuery } from '@vueuse/core'

export const useScreen = createSharedComposable(() => {
  const isDesktop = useMediaQuery('(min-width: 56.25rem)')
  const isWide = useMediaQuery('(min-width: 75rem)')
  return { isDesktop, isWide }
})
