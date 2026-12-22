import { createCn } from 'cn/config'

/**
 * Joins class names, and keeps only the last class of each group, so that a
 * caller can replace a class of a component. It knows the names that the
 * theme of `app/styles/index.css` adds, such as `text-ui` (a font size, not
 * a color) and `h-row`; `tests/class-names.test.ts` checks each name of the
 * theme.
 */
export const cn = createCn({
  extend: {
    theme: {
      text: ['ui'],
      shadow: ['overlay'],
      spacing: [
        'activitybar',
        'caption-button',
        'icon',
        'icon-lg',
        'icon-sm',
        'row',
        'status-dot',
        'statusbar',
        'tab',
        'titlebar',
        'traffic-lights',
        'tree-indent',
        'tree-pad',
      ],
      container: ['measure'],
      tracking: ['display', 'label'],
    },
  },
})
