import { categoryIcon, kindsGrouped, type CategoryIconName } from '@fdv/shared';
import {
  Briefcase,
  Folder,
  GraduationCap,
  House,
  IdCard,
  Landmark,
  PawPrint,
  Receipt,
  Scale,
  Shield,
  Stethoscope,
  Zap,
  type LucideIcon,
} from 'lucide-react-native';
import { createElement } from 'react';
import type { PickOption } from './picker';
import { useColours } from './theme';

/**
 * Each category's icon (app 0.29.0, the vault's `CATEGORY_ICONS`): the
 * shared names in Lucide, as this app's Lucide draws them. Decorative only —
 * the category's name is always said beside it.
 */
const ICONS: Record<CategoryIconName, LucideIcon> = {
  'id-card': IdCard,
  scale: Scale,
  house: House,
  landmark: Landmark,
  receipt: Receipt,
  shield: Shield,
  stethoscope: Stethoscope,
  'graduation-cap': GraduationCap,
  zap: Zap,
  briefcase: Briefcase,
  'paw-print': PawPrint,
  folder: Folder,
};

/** A category's icon; none for no category, or one this app has never heard of. */
export function categoryIconOf(category: string | null | undefined): LucideIcon | null {
  const name = categoryIcon(category);
  return name ? ICONS[name] : null;
}

/** A category's icon, hidden from screen readers (its name is said beside it); nothing for an unknown one. */
export function CategoryIcon(props: { category: string | null | undefined; size?: number; color?: string }) {
  const colours = useColours();
  const icon = categoryIconOf(props.category);
  if (!icon) return null;
  // One of the twelve fixed icons above, never made here: drawn by its name.
  return createElement(icon, {
    color: props.color ?? colours.inkSoft,
    size: props.size ?? 16,
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no',
  });
}

/**
 * Kinds of document to choose from (app 0.29.0), as the web lists them:
 * under their categories' headings in the categories' own order, each
 * heading with its icon, A to Z within each; a household's own kinds under
 * theirs, and one of no category under Other.
 */
export function kindPickOptions(
  kinds: readonly { key: string; label: string; category?: string | null | undefined }[],
): PickOption[] {
  const byLabel = [...kinds].sort((a, b) => a.label.localeCompare(b.label));
  return kindsGrouped(byLabel).map((k) => {
    const icon = categoryIconOf(k.category || 'other');
    return { value: k.key, label: k.label, group: k.group, ...(icon ? { groupIcon: icon } : {}) };
  });
}
