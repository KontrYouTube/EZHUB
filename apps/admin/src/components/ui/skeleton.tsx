import { cn } from "@/lib/utils"

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("cn-skeleton animate-pulse rounded-md bg-shad-muted", className)}
      {...props}
    />
  )
}

export { Skeleton }
