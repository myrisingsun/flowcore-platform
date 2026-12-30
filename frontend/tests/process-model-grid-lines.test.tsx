import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { GridLines, MANY_LINES, type GridLine } from '../src/features/process-model/GridLines'

/** Много связей (спринт 62, ADR-47): в спокойном состоянии линии бледнее, метки условий скрыты. */

const line = (i: number): GridLine =>
  ({
    link: { id: `${i}`, edge: `${i}`, from: '1', to: '2', transfer: true, condition: 'Синт-если' },
    route: {
      id: `${i}`,
      points: [
        { x: 0, y: i },
        { x: 9, y: i },
      ],
      tag: { x: 1, y: 1, width: 9 },
    },
  }) as unknown as GridLine
const draw = (count: number, calm = true) => {
  const { container } = render(
    <GridLines
      lines={Array.from({ length: count }, (_, i) => line(i))}
      inactive={null}
      calm={calm}
      stateOf={() => 'normal'}
    />,
  )
  return {
    many: /many/.test(container.querySelector('svg')!.getAttribute('class')!),
    links: container.querySelectorAll('[data-link]').length,
    tags: container.querySelectorAll('[data-link-tag]').length,
  }
}

it('до порога — как раньше; выше порога — бледнее и без меток, все линии на месте', () => {
  expect(draw(MANY_LINES)).toEqual({ many: false, links: MANY_LINES, tags: MANY_LINES })
  const more = MANY_LINES + 1
  expect(draw(more)).toEqual({ many: true, links: more, tags: 0 })
  // передача другому владельцу и линия того же владельца — в разных группах: и бледные они различимы
  const { container } = render(
    <GridLines
      lines={Array.from({ length: more }, (_, i) => {
        const own = line(i)
        return { ...own, link: { ...own.link, transfer: i % 2 === 0 } }
      })}
      inactive={null}
      calm
      stateOf={() => 'normal'}
    />,
  )
  const groups = [...container.querySelectorAll('[data-kind]')].filter((g) => g.children.length > 0)
  expect(groups.map((g) => g.getAttribute('data-kind'))).toEqual(['own', 'transfer'])
  for (const g of groups)
    for (const link of g.querySelectorAll('[data-link]'))
      expect(link).toHaveAttribute(
        'data-transfer',
        String(g.getAttribute('data-kind') === 'transfer'),
      )
  // есть выбор, поиск или подсветка
  expect(draw(more, false)).toEqual({ many: false, links: more, tags: more })
})
