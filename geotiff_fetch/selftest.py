#!/usr/bin/env python3
"""
selftest.py -- offline test harness for the legend parsing and palette embedding.

Builds a synthetic palette-indexed GeoTIFF and synthetic legends, then drives the
real code in baron_geotiff.py against them. No network and no credentials, so this
runs anywhere and gives the same answer every time.

What it covers
--------------
  legend parsing    both accepted shapes: the CDN's {"palettes":[{"entries":[...]}]}
                    and the flat [{"value":..,"rgba":..,"label":..}] form
                    alpha in the LAST two hex digits, not the first
                    "Undefined" and blank labels excluded from the label map
                    multi-palette legends: --palette selects, out of range raises
                    malformed input raises rather than embedding a wrong palette
  embedding         the colour table reaches the file, alpha survives, and
                    ColorInterp becomes Palette
                    pixels are byte-for-byte identical to the source: the whole
                    point of the copy-then-attach approach
                    VALUE_<idx> tags present for labelled indices, absent for
                    "Undefined"
                    LEGEND_JSON round-trips back to the input document
                    provenance tags land on the dataset
  guards            a non-Byte raster is refused, and the useless partial copy is
                    cleaned up rather than left behind
  values            --values writes each label's number as a Float32 pixel, NaN where
                    there is none, and refuses legends it cannot convert.
                    --color-values adds the legend colours as four more bands
  command line      exit codes, and no old or incomplete coloured or values file
                    left behind after a failure
  qml               the sidecar lists labelled entries and skips "Undefined"

Usage:
    python3 selftest.py [--keep]
"""

import argparse
import contextlib
import io
import json
import logging
import os
import shutil
import sys
import tempfile
from unittest import mock

from osgeo import gdal, osr

gdal.UseExceptions()

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import baron_geotiff as bg                                            # noqa: E402

passed = 0
failures = []


def check(label, ok, detail=''):
    """Record one assertion and print its result."""
    global passed
    print(f'  [{"PASS" if ok else "FAIL"}] {label}{" — " + detail if detail else ""}')
    if ok:
        passed += 1
    else:
        failures.append(label)


# ============================================================================
# Synthetic fixtures
# ============================================================================

# Index 0 and 1 are transparent (alpha 00) and labelled "Undefined", the shape a
# real Baron legend uses for its no-data head. 2..5 carry real values.
CDN_LEGEND = {
    "palettes": [
        {
            "entries": [
                {"color": "#00000000", "value": "Undefined"},
                {"color": "#11223300", "value": "Undefined"},
                {"color": "#01f3f7ff", "value": "0.5 dBZ"},
                {"color": "#25e17dff", "value": "15 dBZ"},
                {"color": "#ffff2180", "value": "35 dBZ"},
                {"color": "#ff0000ff", "value": "45 dBZ"},
            ]
        },
        {
            "mask": "snow",
            "entries": [
                {"color": "#00000000", "value": "Undefined"},
                {"color": "#aabbccff", "value": "snow 1"},
            ],
        },
    ]
}

FLAT_LEGEND = [
    {"value": 0, "rgba": [0, 0, 0, 0], "label": "Undefined"},
    {"value": 2, "rgba": [1, 243, 247, 255], "label": "0.5 dBZ"},
    {"value": 3, "rgba": [37, 225, 125, 255], "label": "15 dBZ"},
]

# The pixel pattern written into every synthetic raster. Includes both transparent
# indices and every labelled index, so the round-trip check is meaningful.
PIXELS = [
    [0, 1, 2],
    [3, 4, 5],
    [2, 0, 5],
]


def build_indexed_tif(path, datatype=gdal.GDT_Byte, bands=1, repeat=1):
    """Write a small georeferenced raster holding the PIXELS pattern, repeat times."""
    driver = gdal.GetDriverByName('GTiff')
    dataset = driver.Create(path, 3, 3 * repeat, bands, datatype)

    # Arbitrary but valid georeferencing: 1-degree pixels near the prime meridian.
    dataset.SetGeoTransform([-1.5, 1.0, 0.0, 1.5, 0.0, -1.0])
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(4326)
    dataset.SetProjection(srs.ExportToWkt())

    for band_index in range(1, bands + 1):
        for block in range(repeat):
            dataset.GetRasterBand(band_index).WriteArray(_as_array(datatype), 0, 3 * block)

    dataset.FlushCache()
    dataset = None
    return path


def _as_array(datatype):
    """PIXELS as a numpy array of the type GDAL expects for datatype."""
    import numpy

    dtype = numpy.float32 if datatype == gdal.GDT_Float32 else numpy.uint8
    return numpy.array(PIXELS, dtype=dtype)


def read_pixels(path):
    """Band 1 of path as a nested list."""
    dataset = gdal.Open(path)
    values = dataset.GetRasterBand(1).ReadAsArray().tolist()
    dataset = None
    return values


# ============================================================================
# Legend parsing
# ============================================================================

def test_parse_palette():
    print('\nparse_palette')

    colors, labels = bg.parse_palette(CDN_LEGEND)

    check('CDN shape: one entry per array position', len(colors) == 6,
          f'got {len(colors)}')
    check('CDN shape: alpha read from the last two hex digits',
          colors[2] == (1, 243, 247, 255), f'got {colors.get(2)}')
    check('CDN shape: transparent entry keeps its rgb and zero alpha',
          colors[1] == (17, 34, 51, 0), f'got {colors.get(1)}')
    check('CDN shape: partial alpha survives', colors[4] == (255, 255, 33, 128),
          f'got {colors.get(4)}')
    check('CDN shape: labels exclude "Undefined"',
          sorted(labels) == [2, 3, 4, 5], f'got {sorted(labels)}')
    check('CDN shape: label text preserved', labels.get(2) == '0.5 dBZ',
          f'got {labels.get(2)}')

    # A flat legend indexes by an explicit 'value' field rather than by position,
    # so index 1 is legitimately absent.
    flat_colors, flat_labels = bg.parse_palette(FLAT_LEGEND)
    check('flat shape: indices come from the value field',
          sorted(flat_colors) == [0, 2, 3], f'got {sorted(flat_colors)}')
    check('flat shape: rgba read verbatim', flat_colors[2] == (1, 243, 247, 255),
          f'got {flat_colors.get(2)}')
    check('flat shape: labels exclude "Undefined"', sorted(flat_labels) == [2, 3],
          f'got {sorted(flat_labels)}')

    second, second_labels = bg.parse_palette(CDN_LEGEND, palette_index=1)
    check('--palette selects the requested palette',
          len(second) == 2 and second_labels.get(1) == 'snow 1',
          f'got {len(second)} entries, label {second_labels.get(1)}')

    for label, bad in [
        ('palette index out of range', (CDN_LEGEND, 9)),
        ('empty palettes list', ({'palettes': []}, 0)),
        ('entries missing', ({'palettes': [{}]}, 0)),
        ('short hex colour', ({'palettes': [{'entries': [{'color': '#fff'}]}]}, 0)),
        ('missing rgba in flat entry', ([{'value': 1, 'label': 'x'}], 0)),
        ('unsupported document', ('not a legend', 0)),
    ]:
        legend, index = bad
        try:
            bg.parse_palette(legend, palette_index=index)
            check(f'rejects {label}', False, 'no exception raised')
        except (ValueError, TypeError, KeyError, IndexError):
            check(f'rejects {label}', True)


# ============================================================================
# Palette embedding
# ============================================================================

def test_write_colored(workdir):
    print('\nwrite_colored')

    raw = build_indexed_tif(os.path.join(workdir, 'raw.tif'))
    colored = os.path.join(workdir, 'raw_color.tif')
    provenance = {
        'PRODUCT': 'C39-0x03EA-0',
        'PROJECTION': 'Standard-Mercator',
        'INSTANCE_TIME': '2026-08-10T14:30:00Z',
        'LEGEND_URL': 'https://static.velocityweather.com/legends/x/y/geotiff_legend.json',
    }

    bg.write_colored(raw, colored, CDN_LEGEND, palette_index=0,
                     provenance=provenance)

    check('colour file created', os.path.exists(colored))
    check('source left in place', os.path.exists(raw))
    check('pixels unchanged by the copy', read_pixels(colored) == PIXELS,
          f'got {read_pixels(colored)}')

    dataset = gdal.Open(colored)
    band = dataset.GetRasterBand(1)
    table = band.GetRasterColorTable()

    check('colour table attached', table is not None)
    if table is not None:
        # A TIFF colour map is always a full 256-entry table, so GDAL pads it.
        check('colour table padded to the TIFF-native 256 entries',
              table.GetCount() == 256, f'got {table.GetCount()}')
        check('colour table rgb matches the legend',
              table.GetColorEntry(2)[:3] == (1, 243, 247),
              f'got {table.GetColorEntry(2)}')
        check('colour table rgb kept for a transparent entry',
              table.GetColorEntry(1)[:3] == (17, 34, 51),
              f'got {table.GetColorEntry(1)}')
        # A TIFF colour map has no alpha channel. GDAL accepts the 4-tuple and
        # drops it, so the mask band and the ALPHA_ tags carry transparency.
        check('colour table reports opaque alpha, as TIFF requires',
              table.GetColorEntry(0)[3] == 255, f'got {table.GetColorEntry(0)}')

    check('band reports a palette interpretation',
          band.GetRasterColorInterpretation() == gdal.GCI_PaletteIndex,
          f'got {band.GetRasterColorInterpretation()}')

    band_tags = band.GetMetadata()
    check('VALUE_ tag written for a labelled index',
          band_tags.get('VALUE_2') == '0.5 dBZ', f'got {band_tags.get("VALUE_2")}')
    check('VALUE_ tag absent for "Undefined"',
          'VALUE_0' not in band_tags and 'VALUE_1' not in band_tags,
          f'got keys {sorted(band_tags)}')
    check('one VALUE_ tag per labelled index',
          len([k for k in band_tags if k.startswith('VALUE_')]) == 4,
          f'got {[k for k in band_tags if k.startswith("VALUE_")]}')

    check('ALPHA_ tag records a fully transparent index',
          band_tags.get('ALPHA_0') == '0', f'got {band_tags.get("ALPHA_0")}')
    check('ALPHA_ tag records partial alpha',
          band_tags.get('ALPHA_4') == '128', f'got {band_tags.get("ALPHA_4")}')
    check('no ALPHA_ tag for an opaque index', 'ALPHA_2' not in band_tags,
          f'got {band_tags.get("ALPHA_2")}')

    # Transparency lands as an internal mask: indices 0 and 1 are alpha 0.
    expected_mask = [[0, 0, 255], [255, 255, 255], [255, 0, 255]]
    mask_band = band.GetMaskBand()
    check('mask band present', mask_band is not None)
    if mask_band is not None:
        check('mask marks exactly the transparent indices',
              mask_band.ReadAsArray().tolist() == expected_mask,
              f'got {mask_band.ReadAsArray().tolist()}')
    check('mask stored inside the TIFF, not as a .msk sidecar',
          not os.path.exists(colored + '.msk'))

    tags = dataset.GetMetadata()
    check('LEGEND_JSON round-trips',
          json.loads(tags.get('LEGEND_JSON', '{}')) == CDN_LEGEND)
    check('palette index recorded', tags.get('LEGEND_PALETTE_INDEX') == '0',
          f'got {tags.get("LEGEND_PALETTE_INDEX")}')
    check('provenance recorded',
          all(tags.get(key) == value for key, value in provenance.items()),
          f'got {[(k, tags.get(k)) for k in provenance]}')

    # NoData must stay unset: the alpha channel carries transparency, and claiming
    # a NoData index would hide real pixel values from a value query.
    check('no NoData value invented', band.GetNoDataValue() is None,
          f'got {band.GetNoDataValue()}')

    dataset = None


def test_write_colored_guards(workdir):
    print('\nwrite_colored guards')

    float_raw = build_indexed_tif(os.path.join(workdir, 'float.tif'),
                                  datatype=gdal.GDT_Float32)
    float_out = os.path.join(workdir, 'float_color.tif')
    try:
        bg.write_colored(float_raw, float_out, CDN_LEGEND)
        check('refuses a non-Byte raster', False, 'no exception raised')
    except ValueError as error:
        check('refuses a non-Byte raster', True)
        check('non-Byte message names the type', 'Byte' in str(error),
              f'got {error}')
    check('no partial copy left behind after a refusal',
          not os.path.exists(float_out))

    multi_raw = build_indexed_tif(os.path.join(workdir, 'multi.tif'), bands=3)
    multi_out = os.path.join(workdir, 'multi_color.tif')
    try:
        bg.write_colored(multi_raw, multi_out, CDN_LEGEND)
        check('refuses a multi-band raster', False, 'no exception raised')
    except ValueError:
        check('refuses a multi-band raster', True)
    check('no partial copy left behind after a multi-band refusal',
          not os.path.exists(multi_out))


# ============================================================================
# Physical values
# ============================================================================

def test_write_values(workdir):
    print('\nwrite_values')
    import math
    import numpy

    values, unit, skipped = bg.parse_values(
        {1: 'Trace', 2: '-0.5 in', 3: '12', 4: '0.5 - 1 in', 5: '27.5 in'})
    check('numbers read, sign and decimals kept',
          values == {2: -0.5, 3: 12.0, 5: 27.5}, f'got {values}')
    check('unit read from the labels', unit == 'in', f'got {unit}')
    check('labels that are not one number are reported, not guessed',
          skipped == {1: 'Trace', 4: '0.5 - 1 in'}, f'got {skipped}')

    raw = build_indexed_tif(os.path.join(workdir, 'v.tif'))
    out = os.path.join(workdir, 'v_values.tif')
    bg.write_values(raw, out, CDN_LEGEND, provenance={'PRODUCT': 'x'})

    source, dataset = gdal.Open(raw), gdal.Open(out)
    band = dataset.GetRasterBand(1)
    got = [[None if math.isnan(v) else v for v in row]
           for row in band.ReadAsArray().tolist()]
    check('pixels hold the physical values',
          got == [[None, None, 0.5], [15, 35, 45], [0.5, None, 45]], f'got {got}')
    check('band is Float32', band.DataType == gdal.GDT_Float32)
    check('NoData is NaN', math.isnan(band.GetNoDataValue()))
    check('unit recorded', band.GetUnitType() == 'dBZ', f'got {band.GetUnitType()}')
    check('georeferencing copied',
          dataset.GetGeoTransform() == source.GetGeoTransform()
          and dataset.GetProjection() == source.GetProjection())
    check('provenance recorded', dataset.GetMetadataItem('PRODUCT') == 'x')
    source = dataset = band = None

    both = os.path.join(workdir, 'v_color_values.tif')
    bg.write_values(raw, both, CDN_LEGEND, with_color=True)
    dataset = gdal.Open(both)
    pixels = dataset.ReadAsArray()
    check('with_color: red, green, blue, alpha, value bands',
          [dataset.GetRasterBand(n).GetColorInterpretation() for n in range(1, 5)]
          == [gdal.GCI_RedBand, gdal.GCI_GreenBand, gdal.GCI_BlueBand, gdal.GCI_AlphaBand]
          and dataset.RasterCount == 5)
    check('with_color: colour, partial alpha, and value share a pixel',
          pixels[:, 1, 1].tolist() == [255, 255, 33, 128, 35],
          f'got {pixels[:, 1, 1].tolist()}')
    check('with_color: transparent pixel has alpha 0 and no value',
          pixels[3, 0, 0] == 0 and math.isnan(pixels[4, 0, 0]))
    check('with_color: unit is on the value band only',
          [dataset.GetRasterBand(n).GetUnitType() for n in (1, 5)] == ['', 'dBZ'])
    dataset = None
    with open(os.path.join(workdir, 'v_color_values.qml')) as handle:
        check('with_color: style written beside the file',
              'type="multibandcolor"' in handle.read())

    mixed = {'palettes': [{'entries': [{'color': '#000000ff', 'value': '1 in'},
                                       {'color': '#000000ff', 'value': '1 mm'}]}]}
    float_raw = build_indexed_tif(os.path.join(workdir, 'vf.tif'),
                                  datatype=gdal.GDT_Float32)
    multi_raw = build_indexed_tif(os.path.join(workdir, 'vm.tif'), bands=3)
    refused = os.path.join(workdir, 'refused.tif')
    for label, source_path, legend, palette in [
        ('a legend with no numeric labels', raw, CDN_LEGEND, 1),
        ('mixed units', raw, mixed, 0),
        ('a non-Byte raster', float_raw, CDN_LEGEND, 0),
        ('a multi-band raster', multi_raw, CDN_LEGEND, 0),
        ('an index below 0', raw, FLAT_LEGEND + [
            {"value": -1, "rgba": [0, 0, 0, 255], "label": "9 dBZ"}], 0),
        ('an index above 255', raw, FLAT_LEGEND + [
            {"value": 256, "rgba": [0, 0, 0, 255], "label": "9 dBZ"}], 0),
    ]:
        try:
            bg.write_values(source_path, refused, legend, palette)
            check(f'refuses {label}', False, 'no exception raised')
        except ValueError:
            check(f'refuses {label}', not os.path.exists(refused))
        except Exception as error:
            check(f'refuses {label}', False, f'got {type(error).__name__}')

    # Labels that start with a number but are not one number with a unit.
    odd = ['1,000', '1/4', '1e3', '1e-3', '5\u201310', '12:00', '5-10', '5mm-10mm', '5+']
    values, unit, skipped = bg.parse_values(dict(enumerate(['1 in'] + odd)))
    check('odd number formats are skipped, not misread',
          values == {0: 1.0} and sorted(skipped.values()) == sorted(odd) and unit == 'in',
          f'got {values}, {unit}')
    for text in ('dBZ', '%', '\u00b0C', 'mm/hr', 'm/s', 'kg/m^2', '\u00b5g/m3', 'g/m\u00b3', '"'):
        try:
            got = bg.parse_values({0: f'2.5 {text}', 1: f'3{text}'})
        except ValueError as error:
            got = error
        check(f'unit {text} accepted', got == ({0: 2.5, 1: 3.0}, text, {}), f'got {got}')

    # 2,400 rows: three strips, the last one short.
    tall = build_indexed_tif(os.path.join(workdir, 'tall.tif'), repeat=800)
    tall_out = os.path.join(workdir, 'tall_color_values.tif')
    bg.write_values(tall, tall_out, CDN_LEGEND, with_color=True)
    dataset = gdal.Open(tall_out)
    pixels = dataset.ReadAsArray()
    dataset = None
    dataset = gdal.Open(both)
    block = dataset.ReadAsArray()
    dataset = None
    check('every strip of a tall raster is correct',
          numpy.array_equal(pixels, numpy.tile(block, (1, 800, 1)), equal_nan=True))

    second = {'palettes': [CDN_LEGEND['palettes'][1], CDN_LEGEND['palettes'][0]]}
    bg.write_values(raw, out, second, palette_index=1)
    dataset = gdal.Open(out)
    check('palette index recorded', dataset.GetMetadataItem('LEGEND_PALETTE_INDEX') == '1')
    dataset = None

    unlabelled = FLAT_LEGEND + [{"value": 4, "rgba": [9, 9, 9, 255], "label": ""}]
    records = []
    handler = logging.Handler()
    handler.emit = lambda record: records.append(record.getMessage())
    logging.getLogger().addHandler(handler)
    try:
        bg.write_values(raw, out, unlabelled)
    finally:
        logging.getLogger().removeHandler(handler)
    check('a visible index with no label is logged, a transparent one is not',
          any('no label' in text and 'index 4)' in text for text in records),
          f'got {records}')


# ============================================================================
# Command line
# ============================================================================

def test_main(workdir):
    print('\nmain')

    folder = os.path.join(workdir, 'cli')
    os.makedirs(folder)
    with open(build_indexed_tif(os.path.join(workdir, 'cli_source.tif')), 'rb') as handle:
        download = handle.read()
    names = ('r_values.tif', 'r_color_values.tif', 'r_color_values.qml')

    def run(legend, *options, old=(), color=False):
        """Run main() on a canned download. Returns (exit code, stderr, files left)."""
        for name in os.listdir(folder):
            os.remove(os.path.join(folder, name))
        for name in old:
            with open(os.path.join(folder, name), 'w') as handle:
                handle.write('OLD')
        argv = ['baron_geotiff.py', '--product', 'p', '--quiet',
                '--output', os.path.join(folder, 'r.tif'),
                '--log-file', os.path.join(workdir, 'cli.log'), *options]
        if not color:
            argv.append('--no-color')
        stderr = io.StringIO()
        with mock.patch.object(sys, 'argv', argv), \
                mock.patch.object(bg, 'get_credentials', return_value=('k', 's', 'u')), \
                mock.patch.object(bg, 'resolve_timestamp', return_value='2026-01-01T00:00:00Z'), \
                mock.patch.object(bg, 'get_geotiff', return_value=download), \
                mock.patch.object(bg, 'get_legend', return_value=(legend, 'url')), \
                contextlib.redirect_stderr(stderr):
            code = bg.main()
        return code, stderr.getvalue(), sorted(os.listdir(folder))

    both = ('--values', '--color-values')
    base = ['r.tif', 'r_legend.json']
    old_values = names + ('r_values.tif.aux.xml', 'r_values.qml')

    code, errors, files = run(CDN_LEGEND, *both, old=old_values)
    sizes = [os.path.getsize(os.path.join(folder, name)) for name in names]
    check('success: exit 0, old files replaced',
          code == 0 and min(sizes) > 3, f'got {code}, {files}')
    check("success: old statistics removed, the user's own style kept",
          'r_values.tif.aux.xml' not in files and 'r_values.qml' in files, f'got {files}')

    text_only = {'palettes': [CDN_LEGEND['palettes'][1]]}
    code, errors, files = run(text_only, *both, old=old_values)
    check('refused legend: exit 2, two FAILED lines',
          code == 2 and errors.count('FAILED') == 2, f'got {code}, {errors!r}')
    check('refused legend: no old values file stays',
          files == base + ['r_values.qml'], f'got {files}')

    code, errors, files = run(None, *both)
    check('empty legend: exit 2 and a FAILED line', code == 2 and 'FAILED' in errors,
          f'got {code}, {errors!r}')

    real_open = open

    def no_qml(path, *rest, **named):
        """Fail part way through the style, as a full disk does."""
        handle = real_open(path, *rest, **named)
        if str(path).endswith('.qml'):
            handle.write('<!DOCTYPE')
            handle.close()
            raise OSError('disk full')
        return handle

    with mock.patch.object(bg, 'open', no_qml, create=True):
        code, errors, files = run(CDN_LEGEND, *both)
    check('style cannot be written: exit 2, the other values file is kept',
          code == 2 and 'disk full' in errors and files == base + ['r_values.tif'],
          f'got {code}, {errors!r}, {files}')

    real_write = gdal.Band.WriteArray
    for error, expected in ((KeyboardInterrupt(), 1), (RuntimeError('full'), 2)):
        with mock.patch.object(gdal.Band, 'WriteArray', side_effect=error):
            code, errors, files = run(CDN_LEGEND, '--color-values')
        check(f'{type(error).__name__} during the write: exit {expected}, nothing incomplete',
              code == expected and not set(names) & set(files), f'got {code}, {files}')
    assert gdal.Band.WriteArray is real_write

    # The coloured copy follows the same rules.
    old_color = ('r_color.tif', 'r_color.tif.aux.xml', 'r_color.qml')
    code, errors, files = run(CDN_LEGEND, color=True, old=old_color)
    check("coloured copy: exit 0, old file replaced, the user's own style kept",
          code == 0 and files == sorted(['r_color.qml', 'r_color.tif'] + base)
          and os.path.getsize(os.path.join(folder, 'r_color.tif')) > 3, f'got {code}, {files}')

    code, errors, files = run({'palettes': []}, '--qml', color=True, old=old_color)
    check('coloured copy refused: exit 2, no old file stays',
          code == 2 and files == base, f'got {code}, {files}')

    def full_disk(source, target):
        """Fail part way through the copy, as a full disk does."""
        with open(target, 'w') as handle:
            handle.write('II')
        raise OSError('disk full')

    with mock.patch.object(shutil, 'copy2', full_disk):
        code, errors, files = run(CDN_LEGEND, '--values', color=True)
    check('coloured copy, disk error: exit 2, nothing incomplete, values still written',
          code == 2 and 'disk full' in errors and files == base + ['r_values.tif'],
          f'got {code}, {files}')

    with mock.patch.object(gdal.Band, 'SetRasterColorTable', side_effect=KeyboardInterrupt()):
        code, errors, files = run(CDN_LEGEND, color=True)
    check('coloured copy, Ctrl-C: nothing incomplete', code == 1 and files == base,
          f'got {code}, {files}')

    code, errors, files = run(CDN_LEGEND, '--color-output', os.path.join(folder, 'r.tif'),
                              color=True)
    with open(os.path.join(folder, 'r.tif'), 'rb') as handle:
        intact = handle.read() == download
    check('coloured copy onto the raw file: exit 2, raw file intact',
          code == 2 and intact, f'got {code}')

    bad_json = os.path.join(workdir, 'bad.json')
    with open(bad_json, 'w') as handle:
        handle.write('{')
    for label, path in (('missing', os.path.join(workdir, 'none.json')), ('invalid', bad_json)):
        code, errors, files = run(CDN_LEGEND, '--legend', path, '--values', color=True)
        check(f'{label} --legend file: exit 2, raw file saved',
              code == 2 and files == ['r.tif'] and 'Legend          : FAILED' in errors,
              f'got {code}, {files}')


# ============================================================================
# QML sidecar
# ============================================================================

def test_write_qml(workdir):
    print('\nwrite_qml')

    colors, labels = bg.parse_palette(CDN_LEGEND)
    qml = os.path.join(workdir, 'style.qml')
    bg.write_qml(colors, labels, qml)

    with open(qml) as handle:
        content = handle.read()

    check('qml written', os.path.exists(qml))
    check('qml declares a paletted renderer', 'type="paletted"' in content)
    check('qml carries a labelled entry',
          'value="2"' in content and '0.5 dBZ' in content)
    check('qml skips "Undefined"', 'Undefined' not in content)
    check('qml keeps alpha', 'alpha="128"' in content)


# ============================================================================
# Runner
# ============================================================================

def main():
    parser = argparse.ArgumentParser(
        description='Offline tests for baron_geotiff.py legend and palette handling.')
    parser.add_argument('--keep', action='store_true',
                        help='keep the temporary working directory for inspection')
    args = parser.parse_args()

    workdir = tempfile.mkdtemp(prefix='baron_geotiff_selftest_')
    print(f'workdir: {workdir}')

    try:
        test_parse_palette()
        test_write_colored(workdir)
        test_write_colored_guards(workdir)
        test_write_values(workdir)
        test_main(workdir)
        test_write_qml(workdir)
    finally:
        if args.keep:
            print(f'\nkept {workdir}')
        else:
            shutil.rmtree(workdir, ignore_errors=True)

    total = passed + len(failures)
    print()
    if failures:
        print(f'{len(failures)} of {total} checks FAILED: {failures}')
        return 1
    print(f'all {total} checks passed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
