import type { ClassAttribute, ClassMethod, ProposedChange } from '@/api/types'

/** UML notation, not language: it is the same in every locale. */
const VISIBILITY_SIGN = { public: '+', protected: '#', private: '-', package: '~' } as const

/** Colour-independent mark of a proposed change. */
export const CHANGE_SIGN: Record<ProposedChange, string> = { add: '+', modify: '~', remove: '−', unchanged: '' }

export function attributeSignature(attribute: ClassAttribute): string {
  const type = attribute.type === undefined ? '' : `: ${attribute.type}`
  const initial = attribute.default === undefined ? '' : ` = ${attribute.default}`
  return `${visibilitySign(attribute)}${attribute.name}${type}${initial}`
}

export function methodSignature(method: ClassMethod): string {
  const parameters = (method.parameters ?? [])
    .map((one) => (one.type === undefined ? one.name : `${one.name}: ${one.type}`))
    .join(', ')
  return `${visibilitySign(method)}${method.name}(${parameters})${method.returns === undefined ? '' : `: ${method.returns}`}`
}

function visibilitySign(member: ClassAttribute | ClassMethod): string {
  return member.visibility === undefined ? '' : `${VISIBILITY_SIGN[member.visibility]} `
}
