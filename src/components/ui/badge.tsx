import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

const badgeVariants = cva(
  'inline-flex items-center gap-1 h-5 px-2 rounded-none border text-[11.5px] font-medium leading-none whitespace-nowrap select-none',
  {
    variants: {
      variant: {
        default: 'border-line2 bg-surface text-ink2',
        info: 'border-accent-line bg-accent-soft text-accent',
        warning: 'border-amber-line bg-amber-soft text-amber',
        success: 'border-emerald-line bg-emerald-soft text-emerald',
        danger: 'border-danger-line bg-danger-soft text-danger',
        muted: 'border-line bg-surface text-ink3',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
