import type { TFunction } from 'i18next';
import type { RoleRef } from './types';

/** System roles are stored with English names; show them in the interface language. */
export function roleName(t: TFunction, role: RoleRef) {
  return role.systemKey ? t(`roles.sys_${role.systemKey}`) : role.name;
}
