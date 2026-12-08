import { Link } from 'react-router-dom';
import { ArrowLeft, Map as MapIcon } from 'lucide-react';
import { useTaskMapNavigation } from '../components/AppShell';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';

interface PhaseTwoPlaceholderPageProps {
  code: string;
  title: string;
  description: string;
}

export function PhaseTwoPlaceholderPage({
  code,
  title,
  description,
}: PhaseTwoPlaceholderPageProps) {
  const role = useAuthStore((state) => state.user?.role);
  const { homePath, mapPath } = useTaskMapNavigation(role);
  const { t } = useI18n();
  const homeLabel = role === 'admin' ? 'nav_archive' : role === 'reviewer' ? 'nav_reviews' : 'nav_tasks';
  const mapLabel = role === 'surveyor' ? 'nav_map_edit' : 'nav_map_review';

  return (
    <div className="max-w-[820px] mx-auto px-6 py-16">
      <div className="bg-white border border-[#E4E7EC] rounded p-8">
        <div className="text-xs font-mono-tabular text-[#71717A]">{code}</div>
        <h1 className="text-xl font-semibold text-[#18181B] mt-1">{title}</h1>
        <p className="text-sm text-[#52525B] mt-2 leading-relaxed">{description}</p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Link
            to={homePath}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-[#18181B] bg-white hover:bg-[#F7F8FA] border border-[#D0D5DD] rounded"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t(homeLabel)}</span>
          </Link>
          {mapPath && (
            <Link
              to={mapPath}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded"
            >
              <MapIcon className="w-3.5 h-3.5" />
              <span>{t(mapLabel)}</span>
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
