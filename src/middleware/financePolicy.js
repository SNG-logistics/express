import {normalizeRole,requireRole,ROLES_FINANCE,ROLES_FINANCE_VIEW} from './auth.js'

const policy = {
  view: ROLES_FINANCE_VIEW,
  post: ROLES_FINANCE,
  expense: [...ROLES_FINANCE,'dispatcher','driver_support'],
  manage: ['admin','manager'],
  owner: ['owner']
}
export const financeGuard = Object.freeze(Object.fromEntries(
  Object.entries(policy).map(([key,roles])=>[key,requireRole(roles)])
))
export function permissions(user){
  const role=normalizeRole(user?.role)
  return Object.fromEntries(Object.entries(policy).map(([key,roles])=>[
    key,role==='owner'||roles.includes(role)
  ]))
}
