import { installBackGuard } from "@/lib/back-guard";
import { installHeldEnterGuard } from "@/lib/held-enter";

// Runs before the router starts; see the explanation there.
installBackGuard();
installHeldEnterGuard();
