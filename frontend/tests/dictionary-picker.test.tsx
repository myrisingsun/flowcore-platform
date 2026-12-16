import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { zodResolver } from '@hookform/resolvers/zod'
import { Controller, useForm } from 'react-hook-form'
import { useState } from 'react'
import { z } from 'zod'
import { describe, expect, it, vi } from 'vitest'
import { DictionaryPicker } from '../src/features/processes/DictionaryPicker'

const OPTIONS = [
  { id: 1, name: 'Синт-Договор поставки', hint: 'Документ' },
  { id: 2, name: 'Синт-Акт' },
]

/** Поле с состоянием: текст хранит родитель, как форма. */
function Host({
  onChange,
  allowAdd,
  onEscape,
}: {
  onChange: (text: string) => void
  allowAdd?: boolean
  onEscape?: () => void
}) {
  const [value, setValue] = useState('')
  return (
    <div onKeyDown={(event) => event.key === 'Escape' && onEscape?.()}>
      <DictionaryPicker
        label="Название"
        value={value}
        options={OPTIONS}
        allowAdd={allowAdd}
        onChange={(text) => {
          setValue(text)
          onChange(text)
        }}
      />
    </div>
  )
}

const optionNames = () => screen.queryAllByRole('option').map((o) => o.textContent)

describe('DictionaryPicker', () => {
  it('shows matches by substring ignoring case and spaces', async () => {
    render(<Host onChange={vi.fn()} />)
    await userEvent.type(screen.getByRole('combobox', { name: 'Название' }), '  договор ')
    const options = screen.getAllByRole('option')
    expect(options.filter((o) => o.textContent?.includes('Синт-Договор поставки'))).toHaveLength(1)
    expect(screen.queryByRole('option', { name: /Синт-Акт/ })).toBeNull()
  })

  it('offers add only without exact match', async () => {
    render(<Host onChange={vi.fn()} />)
    const input = screen.getByRole('combobox', { name: 'Название' })
    await userEvent.type(input, 'синт-акт')
    expect(screen.queryByText('Добавить «синт-акт» в справочник')).toBeNull()
    await userEvent.clear(input)
    await userEvent.type(input, 'Синт-Счёт')
    expect(screen.getByText('Добавить «Синт-Счёт» в справочник')).toBeInTheDocument()
  })

  it('does not offer add when allowAdd is false', async () => {
    render(<Host onChange={vi.fn()} allowAdd={false} />)
    await userEvent.type(screen.getByRole('combobox', { name: 'Название' }), 'Синт-Счёт')
    expect(screen.queryByText(/Добавить/)).toBeNull()
  })

  it('keyboard selects option', async () => {
    const onChange = vi.fn()
    render(<Host onChange={onChange} />)
    await userEvent.type(screen.getByRole('combobox', { name: 'Название' }), 'акт')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenLastCalledWith('Синт-Акт')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('keyboard picks add row', async () => {
    const onChange = vi.fn()
    render(<Host onChange={onChange} />)
    await userEvent.type(screen.getByRole('combobox', { name: 'Название' }), 'Синт-Счёт')
    // совпадений нет — единственная строка «Добавить…»
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenLastCalledWith('Синт-Счёт')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('shows a kind hint next to the option', async () => {
    render(<Host onChange={vi.fn()} />)
    await userEvent.type(screen.getByRole('combobox', { name: 'Название' }), 'договор')
    expect(optionNames()[0]).toContain('Документ')
  })

  it('Escape closes the list but not the parent', async () => {
    const onEscape = vi.fn()
    render(<Host onChange={vi.fn()} onEscape={onEscape} />)
    await userEvent.type(screen.getByRole('combobox', { name: 'Название' }), 'акт')
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onEscape).not.toHaveBeenCalled()
  })
})

describe('DictionaryPicker в форме', () => {
  function Form() {
    const { control, handleSubmit } = useForm<{ name: string }>({
      resolver: zodResolver(z.object({ name: z.string().min(1, 'Укажите название') })),
      defaultValues: { name: '' },
    })
    return (
      <form onSubmit={handleSubmit(() => undefined)} noValidate>
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <DictionaryPicker
              ref={field.ref}
              label="Название"
              maxLength={500}
              options={OPTIONS}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={fieldState.error?.message}
            />
          )}
        />
        <button type="submit">Сохранить</button>
      </form>
    )
  }

  it('input has maxLength', () => {
    render(<Form />)
    expect(screen.getByRole('combobox', { name: 'Название' })).toHaveAttribute('maxlength', '500')
  })

  it('validation error focuses the picker input', async () => {
    render(<Form />)
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Укажите название')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Название' })).toHaveFocus()
  })
})
