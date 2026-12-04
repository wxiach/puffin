import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-none font-sans font-medium tracking-[-0.01em] transition-[background-color,border-color,color,opacity,transform,box-shadow] duration-120 select-none cursor-pointer active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:outline-offset-2',
  {
    variants: {
      variant: {
        default:
          'border border-accent bg-accent text-white shadow-[0_1px_2px_rgba(0,122,255,0.26),inset_0_1px_0_rgba(255,255,255,0.18)] hover:bg-accent-hover hover:border-accent-hover',
        outline:
          'border border-line2 bg-surface text-ink shadow-[0_1px_1px_rgba(0,0,0,0.04)] hover:bg-hover hover:border-line3',
        ghost:
          'border border-transparent bg-transparent text-ink2 hover:bg-hover hover:text-ink',
        danger:
          'border border-danger bg-danger text-white shadow-[0_1px_2px_rgba(255,59,48,0.24),inset_0_1px_0_rgba(255,255,255,0.16)] hover:bg-danger-hover hover:border-danger-hover',
        'danger-outline':
          'border border-danger-line bg-surface text-danger hover:bg-danger-soft',
        'danger-ghost':
          'border border-transparent bg-transparent text-danger hover:bg-danger-soft',
        link:
          'border-0 bg-transparent text-ink3 underline underline-offset-4 decoration-line3 hover:text-ink p-0 h-auto active:scale-100',
      },
      size: {
        xs: 'h-6 px-2.5 text-xs',
        sm: 'h-7 px-3 text-xs',
        default: 'h-[30px] px-3.5 text-[13px]',
        icon: 'h-7 w-7 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  ),
);
Button.displayName = 'Button';
