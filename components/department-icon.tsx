import { ShoppingBag, Wrench, Calculator, Truck, Package, Megaphone, Users, Laptop, Store, Headphones, Building2, ShieldCheck, Crown, Sparkles, type LucideIcon } from "lucide-react";
import type { DepartmentIcon as Key } from "@/lib/hr-org-icons";

const ICON: Record<Key, LucideIcon> = {
  sales: ShoppingBag, service: Wrench, money: Calculator, delivery: Truck, stock: Package, marketing: Megaphone,
  people: Users, tech: Laptop, store: Store, support: Headphones, office: Building2, security: ShieldCheck,
  management: Crown, cleaning: Sparkles,
};

export function DepartmentIcon({ icon, size = 20 }: { icon: Key; size?: number }) {
  const I = ICON[icon] ?? Building2;
  return <I size={size} strokeWidth={1.8} aria-hidden="true" />;
}
