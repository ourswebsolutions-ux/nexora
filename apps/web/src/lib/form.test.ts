import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { z } from 'zod'
import { ApiError } from './api/types'
import { useForm } from './form'

const Schema = z.object({ name: z.string().trim().min(1, 'Required'), age: z.number().int().min(18, 'Must be 18 or over') })

describe('useForm', () => {
  it('validates and returns parsed data only when valid', () => {
    const { result } = renderHook(() => useForm(Schema, { name: '', age: 10 }))
    let out: unknown
    act(() => {
      out = result.current.validate()
    })
    expect(out).toBeNull()
    expect(result.current.errors).toMatchObject({ name: 'Required', age: 'Must be 18 or over' })

    act(() => {
      result.current.set('name', '  Ada ')
      result.current.set('age', 30)
    })
    act(() => {
      out = result.current.validate()
    })
    expect(out).toEqual({ name: 'Ada', age: 30 })
    expect(result.current.errors).toEqual({})
  })

  it('shows field errors from the server', () => {
    const { result } = renderHook(() => useForm(Schema, { name: 'Ada', age: 30 }))
    act(() => result.current.applyServerError(new ApiError('Bad', 400, { name: 'Already taken' })))
    expect(result.current.errors.name).toBe('Already taken')
  })
})
