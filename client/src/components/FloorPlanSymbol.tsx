/**
 * FloorPlanSymbol - Professional 2D floor plan equipment symbols
 * Renders equipment as proper architectural floor plan icons
 * Uses viewBox with preserveAspectRatio for consistent scaling within containers
 */

interface FloorPlanSymbolProps {
  type: string;
  width?: number | string;
  height?: number | string;
  color?: string;
  label?: string;
  capacity?: string;
  showCapacity?: boolean;
}

export function FloorPlanSymbol({ 
  type, 
  width = 60, 
  height = 60, 
  color = "#3b82f6",
  label,
  capacity,
  showCapacity = true
}: FloorPlanSymbolProps) {
  const strokeColor = "#1a1a2e";
  const strokeWidth = 2;
  
  const renderSymbol = () => {
    switch(type) {
      case "washer":
        return (
          <svg viewBox="0 0 60 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="56" rx="4" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="32" r="20" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="32" r="14" fill="none" stroke={strokeColor} strokeWidth="1.5" strokeDasharray="4 2" />
            <circle cx="30" cy="32" r="6" fill={strokeColor} opacity="0.3" />
            <rect x="8" y="6" width="44" height="8" rx="2" fill={strokeColor} opacity="0.2" />
            <circle cx="14" cy="10" r="2" fill={strokeColor} opacity="0.5" />
            <circle cx="22" cy="10" r="2" fill={strokeColor} opacity="0.5" />
          </svg>
        );
        
      case "dryer":
        return (
          <svg viewBox="0 0 60 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="56" rx="4" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="32" r="20" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="32" r="16" fill="none" stroke={strokeColor} strokeWidth="1" />
            <path d="M20 32 Q30 22 40 32 Q30 42 20 32" fill="none" stroke={strokeColor} strokeWidth="1.5" opacity="0.6" />
            <rect x="8" y="6" width="44" height="8" rx="2" fill={strokeColor} opacity="0.2" />
            <rect x="44" y="8" width="6" height="4" rx="1" fill={strokeColor} opacity="0.4" />
          </svg>
        );
        
      case "stack":
      case "combo":
        return (
          <svg viewBox="0 0 60 80" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="76" rx="4" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="24" r="14" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="24" r="8" fill="none" stroke={strokeColor} strokeWidth="1" strokeDasharray="3 2" />
            <line x1="6" y1="42" x2="54" y2="42" stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="60" r="14" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="30" cy="60" r="10" fill="none" stroke={strokeColor} strokeWidth="1" />
            <text x="30" y="10" textAnchor="middle" fontSize="7" fill={strokeColor} fontWeight="bold">W</text>
            <text x="30" y="78" textAnchor="middle" fontSize="7" fill={strokeColor} fontWeight="bold">D</text>
          </svg>
        );
        
      case "table":
      case "furniture":
        return (
          <svg viewBox="0 0 80 40" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="4" y="4" width="72" height="32" rx="2" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="10" cy="36" r="4" fill={strokeColor} opacity="0.4" />
            <circle cx="70" cy="36" r="4" fill={strokeColor} opacity="0.4" />
            <circle cx="10" cy="4" r="4" fill={strokeColor} opacity="0.4" />
            <circle cx="70" cy="4" r="4" fill={strokeColor} opacity="0.4" />
          </svg>
        );
        
      case "seating":
        return (
          <svg viewBox="0 0 80 30" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="76" height="26" rx="3" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <rect x="6" y="6" width="16" height="18" rx="2" fill={strokeColor} opacity="0.15" />
            <rect x="26" y="6" width="16" height="18" rx="2" fill={strokeColor} opacity="0.15" />
            <rect x="46" y="6" width="16" height="18" rx="2" fill={strokeColor} opacity="0.15" />
            <rect x="66" y="6" width="10" height="18" rx="2" fill={strokeColor} opacity="0.15" />
          </svg>
        );
        
      case "vending":
        return (
          <svg viewBox="0 0 50 70" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="46" height="66" rx="3" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <rect x="6" y="6" width="38" height="30" rx="2" fill={strokeColor} opacity="0.15" />
            <rect x="10" y="10" width="10" height="8" rx="1" fill={strokeColor} opacity="0.25" />
            <rect x="24" y="10" width="10" height="8" rx="1" fill={strokeColor} opacity="0.25" />
            <rect x="10" y="22" width="10" height="8" rx="1" fill={strokeColor} opacity="0.25" />
            <rect x="24" y="22" width="10" height="8" rx="1" fill={strokeColor} opacity="0.25" />
            <rect x="10" y="42" width="30" height="10" rx="2" fill={strokeColor} opacity="0.2" />
            <circle cx="40" cy="58" r="4" fill={strokeColor} opacity="0.4" />
          </svg>
        );
        
      case "atm":
        return (
          <svg viewBox="0 0 40 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="36" height="56" rx="3" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <rect x="6" y="6" width="28" height="20" rx="2" fill={strokeColor} opacity="0.2" />
            <rect x="8" y="30" width="24" height="16" rx="1" fill={strokeColor} opacity="0.15" />
            <rect x="10" y="32" width="6" height="4" rx="0.5" fill={strokeColor} opacity="0.3" />
            <rect x="18" y="32" width="6" height="4" rx="0.5" fill={strokeColor} opacity="0.3" />
            <rect x="26" y="32" width="4" height="4" rx="0.5" fill={strokeColor} opacity="0.3" />
            <rect x="14" y="50" width="12" height="4" rx="1" fill={strokeColor} opacity="0.4" />
            <text x="20" y="18" textAnchor="middle" fontSize="10" fill={strokeColor} fontWeight="bold">ATM</text>
          </svg>
        );
        
      case "changer":
        return (
          <svg viewBox="0 0 50 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="46" height="56" rx="3" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <rect x="6" y="6" width="38" height="20" rx="2" fill={strokeColor} opacity="0.2" />
            <rect x="10" y="10" width="30" height="12" rx="1" fill={strokeColor} opacity="0.15" />
            <circle cx="25" cy="40" r="10" fill={strokeColor} opacity="0.2" />
            <text x="25" y="44" textAnchor="middle" fontSize="12" fill={strokeColor} fontWeight="bold">$</text>
            <rect x="10" y="52" width="30" height="4" rx="1" fill={strokeColor} opacity="0.3" />
          </svg>
        );
        
      case "sink":
        return (
          <svg viewBox="0 0 50 40" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="46" height="36" rx="3" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <ellipse cx="25" cy="22" rx="16" ry="10" fill={strokeColor} opacity="0.2" />
            <circle cx="25" cy="24" r="3" fill={strokeColor} opacity="0.4" />
            <rect x="22" y="4" width="6" height="8" rx="1" fill={strokeColor} opacity="0.3" />
            <circle cx="25" cy="6" r="2" fill={strokeColor} opacity="0.5" />
          </svg>
        );
        
      case "door":
        return (
          <svg viewBox="0 0 60 20" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="8" width="56" height="4" fill={strokeColor} />
            <path d="M2 8 Q30 -20 58 8" fill="none" stroke={strokeColor} strokeWidth="1.5" strokeDasharray="4 2" />
            <circle cx="50" cy="10" r="3" fill={color} stroke={strokeColor} strokeWidth="1" />
          </svg>
        );
        
      case "window":
        return (
          <svg viewBox="0 0 60 20" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="4" width="56" height="12" rx="1" fill="#87CEEB" stroke={strokeColor} strokeWidth={strokeWidth} opacity="0.6" />
            <line x1="30" y1="4" x2="30" y2="16" stroke={strokeColor} strokeWidth="1.5" />
            <line x1="2" y1="10" x2="58" y2="10" stroke={strokeColor} strokeWidth="1" />
          </svg>
        );
        
      case "column":
        return (
          <svg viewBox="0 0 30 30" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="26" height="26" fill={strokeColor} stroke={strokeColor} strokeWidth={strokeWidth} />
          </svg>
        );
        
      case "wall":
        return (
          <svg viewBox="0 0 80 10" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="0" y="0" width="80" height="10" fill={strokeColor} />
          </svg>
        );
        
      case "restroom":
        return (
          <svg viewBox="0 0 60 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="56" rx="4" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <ellipse cx="20" cy="30" rx="10" ry="14" fill="none" stroke={strokeColor} strokeWidth="1.5" />
            <circle cx="20" cy="22" r="3" fill={strokeColor} opacity="0.4" />
            <rect x="36" y="18" width="16" height="24" rx="2" fill="none" stroke={strokeColor} strokeWidth="1.5" />
            <rect x="40" y="22" width="8" height="6" rx="1" fill={strokeColor} opacity="0.2" />
            <text x="30" y="54" textAnchor="middle" fontSize="8" fill={strokeColor} fontWeight="bold">WC</text>
          </svg>
        );
        
      case "storage":
        return (
          <svg viewBox="0 0 60 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="56" rx="2" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} strokeDasharray="6 3" />
            <line x1="10" y1="20" x2="50" y2="20" stroke={strokeColor} strokeWidth="1" opacity="0.4" />
            <line x1="10" y1="35" x2="50" y2="35" stroke={strokeColor} strokeWidth="1" opacity="0.4" />
            <line x1="10" y1="50" x2="50" y2="50" stroke={strokeColor} strokeWidth="1" opacity="0.4" />
            <text x="30" y="14" textAnchor="middle" fontSize="8" fill={strokeColor}>STORAGE</text>
          </svg>
        );
        
      case "cart":
        return (
          <svg viewBox="0 0 40 50" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="4" y="4" width="32" height="36" rx="2" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <line x1="4" y1="16" x2="36" y2="16" stroke={strokeColor} strokeWidth="1" />
            <line x1="4" y1="28" x2="36" y2="28" stroke={strokeColor} strokeWidth="1" />
            <circle cx="10" cy="46" r="4" fill={strokeColor} opacity="0.5" />
            <circle cx="30" cy="46" r="4" fill={strokeColor} opacity="0.5" />
          </svg>
        );
        
      case "dogwash":
        return (
          <svg viewBox="0 0 60 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="56" rx="6" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <ellipse cx="30" cy="32" rx="18" ry="14" fill="none" stroke={strokeColor} strokeWidth="1.5" />
            <circle cx="24" cy="28" r="2" fill={strokeColor} />
            <circle cx="36" cy="28" r="2" fill={strokeColor} />
            <ellipse cx="30" cy="36" rx="4" ry="3" fill={strokeColor} opacity="0.4" />
            <path d="M18 20 Q14 12 20 10" stroke={strokeColor} strokeWidth="2" fill="none" />
            <path d="M42 20 Q46 12 40 10" stroke={strokeColor} strokeWidth="2" fill="none" />
          </svg>
        );
        
      case "arcade":
      case "entertainment":
        return (
          <svg viewBox="0 0 50 70" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="46" height="66" rx="4" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <rect x="6" y="6" width="38" height="28" rx="2" fill={strokeColor} opacity="0.2" />
            <rect x="10" y="10" width="30" height="20" rx="1" fill="#111" opacity="0.3" />
            <circle cx="16" cy="48" r="6" fill={strokeColor} opacity="0.3" />
            <circle cx="34" cy="48" r="4" fill={strokeColor} opacity="0.3" />
            <circle cx="34" cy="56" r="4" fill={strokeColor} opacity="0.3" />
          </svg>
        );
        
      case "counter":
        return (
          <svg viewBox="0 0 80 30" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="76" height="26" rx="2" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <line x1="2" y1="8" x2="78" y2="8" stroke={strokeColor} strokeWidth="1.5" />
          </svg>
        );
        
      case "utility":
        return (
          <svg viewBox="0 0 50 50" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="46" height="46" rx="3" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="25" cy="25" r="12" fill="none" stroke={strokeColor} strokeWidth="1.5" />
            <path d="M25 13 L25 18 M25 32 L25 37 M13 25 L18 25 M32 25 L37 25" stroke={strokeColor} strokeWidth="2" />
          </svg>
        );
        
      case "bulkhead":
        return (
          <svg viewBox="0 0 60 20" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="16" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} opacity="0.7" />
            <line x1="2" y1="18" x2="58" y2="18" stroke={strokeColor} strokeWidth="2" />
          </svg>
        );

      case "accessory":
        return (
          <svg viewBox="0 0 40 40" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <circle cx="20" cy="20" r="16" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            <circle cx="20" cy="20" r="8" fill={strokeColor} opacity="0.2" />
          </svg>
        );

      default:
        return (
          <svg viewBox="0 0 60 60" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
            <rect x="2" y="2" width="56" height="56" rx="4" fill={color} stroke={strokeColor} strokeWidth={strokeWidth} />
            {label && (
              <text x="30" y="34" textAnchor="middle" fontSize="10" fill={strokeColor} fontWeight="bold">{label}</text>
            )}
          </svg>
        );
    }
  };
  
  return (
    <div 
      className="flex items-center justify-center relative" 
      style={{ width: width, height: height }}
    >
      {renderSymbol()}
      {showCapacity && capacity && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span className="text-white text-[9px] font-bold drop-shadow-md bg-black/30 px-1 rounded">
            {capacity}
          </span>
        </div>
      )}
    </div>
  );
}

export default FloorPlanSymbol;
