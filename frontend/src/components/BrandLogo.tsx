interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showText?: boolean;
  tone?: 'light' | 'dark';
}

/**
 * LAI-LCS 专属几何测绘标识
 */
export function BrandLogo({ size = 'md', showText = true, tone = 'light' }: BrandLogoProps) {
  const iconDim = size === 'sm' ? 'w-5 h-5' : size === 'lg' ? 'w-7 h-7' : 'w-6 h-6';
  const textSize =
    size === 'sm' ? 'text-[13.5px]' : size === 'lg' ? 'text-[18px]' : 'text-[15px]';

  const frameStroke = tone === 'dark' ? '#E4E7EC' : '#18181B';
  const textColor = tone === 'dark' ? 'text-white' : 'text-[#18181B]';
  const primaryParcel = tone === 'dark' ? '#5FA8D3' : '#1B4965';

  return (
    <span className="inline-flex items-center gap-2 select-none whitespace-nowrap shrink-0">
      <svg
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`${iconDim} shrink-0`}
        aria-hidden="true"
      >
        <path
          d="M3 8.5V4.5C3 3.67157 3.67157 3 4.5 3H8.5M19.5 3H23.5C24.3284 3 25 3.67157 25 4.5V8.5M25 19.5V23.5C25 24.3284 24.3284 25 23.5 25H19.5M8.5 25H4.5C3.67157 25 3 24.3284 3 23.5V19.5"
          stroke={frameStroke}
          strokeWidth="1.75"
          strokeLinecap="square"
        />
        <polygon points="7,7 15,7 12.5,14.5 7,13" fill={primaryParcel} />
        <polygon points="16.5,7 21,7 21,15.5 14,14.5" fill="#43A047" fillOpacity="0.85" />
        <polygon points="7,14.8 12.6,16.2 14.5,21 7,21" fill="#E53935" fillOpacity="0.85" />
        <polygon points="14.2,16.2 21,17.2 21,21 16,21" fill="#1E88E5" fillOpacity="0.85" />
        <circle cx="13.5" cy="15.2" r="1.4" fill="#FFFFFF" stroke={frameStroke} strokeWidth="1.2" />
      </svg>
      {showText && (
        <span className={`${textSize} font-semibold tracking-[0.04em] leading-none ${textColor}`}>
          软件课设
        </span>
      )}
    </span>
  );
}
