package com.lailcs.service;

import com.lailcs.domain.Rows.ImageRow;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class ImageResolutionTest {
    @Test
    void measuresGeographicPixelsFromStoredFootprint() {
        var image = image("EPSG:4326", .00002, 114.17, 30.60616, 114.17512, 30.61);
        assertEquals(2.217, ImageResolution.metersPerPixel(image), .005);
    }

    @Test
    void preservesMetricAndConvertsLinearCrsUnits() {
        var metric = image("EPSG:32610", 30.0, null, null, null, null);
        var feet = image("EPSG:2227", 10.0, null, null, null, null);
        assertEquals(30.0, ImageResolution.metersPerPixel(metric), 1e-6);
        assertEquals(3.048006, ImageResolution.metersPerPixel(feet), 1e-6);
    }

    @Test
    void legacyWithoutUsableCoordinatesHasNoReportedMeters() {
        var image = image("EPSG:4326", .00002, null, null, null, null);
        assertNull(ImageResolution.metersPerPixel(image));
    }

    private static ImageRow image(String crs, double scale, Double west, Double south, Double east, Double north) {
        return new ImageRow(null, null, "影像.tif", null, null, 0, 256, 192, crs,
                scale, west, south, east, north, 1, null, null, null, null, null, null);
    }
}
