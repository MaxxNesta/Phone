/** The icons a department card can wear (keys; components/department-icon.tsx draws them). */
export const DEPARTMENT_ICONS = {
  sales: "Sales", service: "Service & repair", money: "Accounts & finance", delivery: "Delivery",
  stock: "Warehouse & stock", marketing: "Marketing", people: "Admin & HR", tech: "IT", store: "Shop floor",
  support: "Customer care", office: "Office", security: "Security", management: "Management", cleaning: "Cleaning",
} as const;
export type DepartmentIcon = keyof typeof DEPARTMENT_ICONS;

const GUESS: [RegExp, DepartmentIcon][] = [
  [/sale|sell|retail|counter/i, "sales"], [/service|repair|tech(nician)?s?\b|fix/i, "service"],
  [/account|financ|cash|audit|tax/i, "money"], [/deliver|logist|driver|transport/i, "delivery"],
  [/ware|stock|store ?room|inventory|purchas/i, "stock"], [/market|brand|promo|social/i, "marketing"],
  [/\bhr\b|human|admin|people/i, "people"], [/\bit\b|software|system|develop/i, "tech"],
  [/shop|branch|outlet|showroom/i, "store"], [/customer|support|care|call/i, "support"],
  [/secur|guard/i, "security"], [/manage|director|head|board|ceo/i, "management"], [/clean|house ?keep/i, "cleaning"],
];

/** The chosen icon, or one guessed from the name. */
export function departmentIcon(name: string, icon: string | null): DepartmentIcon {
  if (icon && icon in DEPARTMENT_ICONS) return icon as DepartmentIcon;
  return GUESS.find(([re]) => re.test(name))?.[1] ?? "office";
}
