import { APP_STORE_URL, openExternalLink, PLAY_STORE_URL } from "@/lib/app-links";
import { productName } from "@/lib/brand";
import { t } from "@/lib/i18n";

export function PhoneAppLink({ className = "" }: { className?: string }) {
  const linkClass = "text-[12px] text-accent hover:underline";
  return (
    <div className={`flex flex-wrap justify-center gap-x-3 gap-y-0.5 ${className}`}>
      <button type="button" data-phone-app-link="android" onClick={() => void openExternalLink(PLAY_STORE_URL)} className={linkClass}>
        {t("phone.code.getAndroid", { app: productName() })}
      </button>
      <button type="button" data-phone-app-link="iphone" onClick={() => void openExternalLink(APP_STORE_URL)} className={linkClass}>
        {t("phone.code.getIphone", { app: productName() })}
      </button>
    </div>
  );
}
