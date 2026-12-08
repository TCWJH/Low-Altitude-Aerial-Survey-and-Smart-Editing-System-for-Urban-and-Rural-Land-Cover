package com.lailcs.service;

import com.lailcs.domain.Rows.ImageRow;
import org.geotools.measure.Units;
import org.geotools.referencing.CRS;
import org.geotools.referencing.GeodeticCalculator;

import javax.measure.Unit;

final class ImageResolution {
    private ImageResolution() {
    }

    static Double metersPerPixel(ImageRow image) {
        // The stored scale is in the original CRS units, including rows uploaded before this conversion.
        Double nativeScale = image.resolutionM();
        if (positive(nativeScale) && image.crs() != null) {
            try {
                var crs = image.crs().startsWith("EPSG:")
                        ? CRS.decode(image.crs(), true) : CRS.parseWKT(image.crs());
                var horizontal = CRS.getHorizontalCRS(crs);
                if (horizontal != null) {
                    var axes = horizontal.getCoordinateSystem();
                    Unit<?> unit = axes.getAxis(0).getUnit();
                    if (unit != null && unit.equals(axes.getAxis(1).getUnit()) && unit.isCompatible(Units.METRE)) {
                        double meters = unit.getConverterToAny(Units.METRE).convert(nativeScale.doubleValue());
                        if (positive(meters)) return meters;
                    }
                }
            } catch (org.geotools.api.referencing.FactoryException | javax.measure.IncommensurableException
                     | IllegalArgumentException e) {
                // A legacy image can still be measured from its saved geographic footprint.
            }
        }
        return fromFootprint(image);
    }

    private static Double fromFootprint(ImageRow image) {
        Double west = image.minLon(), south = image.minLat(), east = image.maxLon(), north = image.maxLat();
        if (!finite(west) || !finite(south) || !finite(east) || !finite(north)
                || west < -180 || east > 180 || south < -90 || north > 90
                || west >= east || south >= north || image.width() < 1 || image.height() < 1) {
            return null;
        }
        // Measure one horizontal and one vertical pixel near the center on the WGS84 ellipsoid.
        double lon = (west + east) / 2, lat = (south + north) / 2;
        double halfLonPixel = (east - west) / (2 * image.width());
        double halfLatPixel = (north - south) / (2 * image.height());
        GeodeticCalculator calculator = new GeodeticCalculator();
        calculator.setStartingGeographicPoint(lon - halfLonPixel, lat);
        calculator.setDestinationGeographicPoint(lon + halfLonPixel, lat);
        double x = calculator.getOrthodromicDistance();
        calculator.setStartingGeographicPoint(lon, lat - halfLatPixel);
        calculator.setDestinationGeographicPoint(lon, lat + halfLatPixel);
        double y = calculator.getOrthodromicDistance();
        double meters = Math.max(x, y);
        return positive(meters) ? meters : null;
    }

    private static boolean positive(Double value) {
        return finite(value) && value > 0;
    }

    private static boolean finite(Double value) {
        return value != null && Double.isFinite(value);
    }
}
