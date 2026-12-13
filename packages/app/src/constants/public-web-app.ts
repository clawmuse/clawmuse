import { brand } from "@/brand.generated";
import { isWeb } from "./platform";

export function isPublicWebApp(): boolean {
  return isWeb && typeof window !== "undefined" && window.location.origin === brand.appBaseUrl;
}
