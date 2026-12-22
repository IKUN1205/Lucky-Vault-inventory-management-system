import React, { memo, useState } from 'react'
import { BrandChip, LangChip } from '../ProductChips'

export const UNIT_STYLE = {
  CASE: 'bg-red-600 text-white ring-2 ring-red-300',
  BOX: 'bg-sky-700 text-white',
  PACK: 'bg-emerald-700 text-white',
  TIN: 'bg-violet-700 text-white',
  SET: 'bg-slate-600 text-white',
}

// `srcs` best first: a file that does not load falls through to the next one, then to the empty box.
export function Picture({ srcs, className = '', empty = null, lazy = false }) {
  const [bad, setBad] = useState(0)
  const src = srcs?.[bad]
  if (!src) return empty
  return (
    <img src={src} alt="" draggable={false} loading={lazy ? 'lazy' : 'eager'} decoding="async"
      className={`object-contain ${className}`} onError={() => setBad(n => n + 1)} />
  )
}

export function UnitWord({ word, className = '' }) {
  return <span data-unit={word} className={`inline-block rounded-lg font-bold tracking-wide ${UNIT_STYLE[word]} ${className}`}>{word}</span>
}

// The lines that say what this row is or why it is on the sheet. Never a quantity.
export function RowHints({ inv, className = '' }) {
  const line = inv.sibling_of
    ? `loose packs from ${inv.sibling_of} — count them here, not on the box line`
    : inv.pinned_pack
      ? 'loose packs — count every loose pack of this kind in the room here, not in the notes'
      : inv.carried_surplus
        ? 'a recent count found these in this room — include them in your count (0 if gone)'
        : null
  if (!inv._caseHint && !line) return null
  return (
    <span className={`block font-semibold ${className}`}>
      {inv._caseHint && <span className="block text-red-300">⚠ {inv._caseHint}</span>}
      {line && <span className="block text-amber-300">↳ {line}</span>}
    </span>
  )
}

// One line of the table (computer) and of the full list (phone). Memoised, and every prop is a plain value or never
// changes, so typing a number re-renders the row it was typed in and nothing else.
export const CountRow = memo(function CountRow({ inv, no, value, active, mark, thumbs, on, locked }) {
  const id = inv.product_id
  return (
    <div
      data-row={id}
      onClick={(e) => { if (e.target.tagName !== 'INPUT') on.open(id) }}
      className={`flex cursor-pointer items-center gap-3 border-b border-l-4 border-b-vault-border/50 px-2 py-1.5 lg:px-3
        ${active ? 'border-l-vault-gold lg:bg-vault-gold/10' : 'border-l-transparent'}
        ${mark === 'again' ? 'bg-amber-400/15' : ''}`}
    >
      <span className="hidden w-6 shrink-0 text-right text-xs text-gray-500 lg:block">{no}</span>
      <span className="flex h-11 w-11 shrink-0 items-center justify-center">
        <Picture srcs={thumbs} lazy className="max-h-full max-w-full" empty={<span className="h-10 w-10 rounded bg-vault-dark" />} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-medium leading-snug text-white lg:text-[15px]">
          <span className="hidden lg:inline-flex"><BrandChip brand={inv.product?.brand} /></span>
          <span className="min-w-0">
            {inv._launch}<LangChip lang={inv.product?.language} />
            {inv._fresh && <span className="ml-2 text-[10px]" title="Recently restocked / sold">🆕</span>}
          </span>
        </span>
        <span className={`block text-xs ${inv._isCase ? 'text-red-300' : 'text-gray-400'}`}>{inv._unitLabel}</span>
        <RowHints inv={inv} className="text-[11px]" />
      </span>
      <UnitWord word={inv._unit} className={`shrink-0 px-2 py-0.5 text-center ${inv._unit === 'CASE' ? 'text-sm' : 'text-[11px]'} w-14 lg:w-16`} />
      <input
        type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off" enterKeyHint="next"
        aria-label={`Count of ${inv.product?.name}`}
        data-count={id}
        disabled={locked}
        value={value}
        onChange={(e) => on.change(id, e.target.value, e.nativeEvent.data)}
        onFocus={(e) => on.focus(id, e.target)}
        onKeyDown={(e) => on.key(id, e)}
        className={`!w-[68px] shrink-0 !px-1 !py-2 text-center text-lg font-semibold tabular-nums lg:!w-24
          ${value !== '' ? '!border-emerald-500/70' : mark ? '!border-amber-400' : ''}`}
      />
    </div>
  )
})
