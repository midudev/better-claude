// The program that previews a path in a window of its own, by the pointer, outside the terminal:
// macOS's, run by `osascript`, and Windows', an exe PowerShell compiles, with what it needs in the
// environment (QUICK_PEEK_FILE, the path; QUICK_PEEK_LIFE, how many seconds at most it stays;
// QUICK_PEEK_HINT, the line that says what a click does; QUICK_PEEK_CODE, for a file of code or
// text, the lines it shows as JSON, an `Excerpt` without its source; on macOS QUICK_PEEK_COPY, `1`
// for a picture, a button that copies it). It writes `shown` once the
// window is up, then a `.` every tenth of a second, so the one reading it is woken to end it, and
// it ends when nobody reads. Else a line saying why: `skip: …`, this path it cannot show (gone, a
// path too long), or `error: …`, this system shows no window. The window never takes the focus or
// the pointer: the terminal keeps both. Only one with the Copy button takes the pointer, never the
// focus: it writes `in` in place of the `.` while the pointer is on it.

/**
 * macOS: JavaScript for Automation drawing an AppKit panel. A file of code or text shows its
 * lines, coloured, numbered, the one the path names lit; any other file its Quick Look thumbnail
 * (a video's frame, an image, a document's first page), else its icon; a folder its icon and its
 * first entries. Under it, the name, the kind, size and age as the system words them (a language's
 * name, and its lines, for code), and where it is; under a picture, a button that copies it.
 */
export const MACOS = String.raw`
ObjC.import('Cocoa')
ObjC.import('QuickLook')

// The colours of a token's kind (code.ts's Kind), on the panel's dark backdrop.
const PALETTE = { k: '569CD6', s: 'CE9178', n: 'B5CEA8', c: '6A9955', t: '4EC9B0', a: '9CDCFE', f: 'DCDCAA', '': 'D4D4D4' }

function run () {
  const env = $.NSProcessInfo.processInfo.environment
  const read = key => { const value = env.objectForKey(key); return value.isNil() ? '' : ObjC.unwrap(value) }
  const say = text => $.NSFileHandle.fileHandleWithStandardOutput.writeData($(text + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
  const path = read('QUICK_PEEK_FILE')
  const files = $.NSFileManager.defaultManager
  const isFolder = Ref()
  if (!files.fileExistsAtPathIsDirectory(path, isFolder)) { say('skip: not there'); return }
  const folder = !!isFolder[0]
  // An accessory app: no Dock icon, never the active one.
  $.NSApplication.sharedApplication.setActivationPolicy(1)

  const mouse = $.NSEvent.mouseLocation
  const screens = $.NSScreen.screens
  let screen = $.NSScreen.mainScreen
  for (let i = 0; i < screens.count; i++) {
    const frame = screens.objectAtIndex(i).frame
    if (mouse.x >= frame.origin.x && mouse.x < frame.origin.x + frame.size.width && mouse.y >= frame.origin.y && mouse.y < frame.origin.y + frame.size.height) screen = screens.objectAtIndex(i)
  }
  const area = screen.visibleFrame
  const scale = screen.backingScaleFactor
  const largest = Math.min(Number(read('QUICK_PEEK_SIZE')) || 360, area.size.width * 0.5, area.size.height * 0.5)

  const url = $.NSURL.fileURLWithPath(path)
  const keys = [$.NSURLLocalizedTypeDescriptionKey, $.NSURLFileSizeKey, $.NSURLContentModificationDateKey]
  const values = url.resourceValuesForKeysError($(keys), $())
  const value = key => (values.isNil() ? $() : values.objectForKey(key))

  // The picture: a text file's lines; else Quick Look's thumbnail; else the icon Finder shows.
  const code = read('QUICK_PEEK_CODE') ? JSON.parse(read('QUICK_PEEK_CODE')) : undefined
  let image = $()
  let width = 0
  let height = 0
  let lines = []
  const inset = 8
  if (code) {
    const mono = $.NSFont.monospacedSystemFontOfSizeWeight(11, 0)
    const inks = {}
    for (const kind in PALETTE) {
      const hex = PALETTE[kind]
      inks[kind] = $.NSColor.colorWithSRGBRedGreenBlueAlpha(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255, 1)
    }
    const gutter = String(code.first + code.lines.length - 1).length
    // A line wider than the plate ends in an ellipsis, its letters not drawn closer: the columns stay.
    const cut = $.NSMutableParagraphStyle.alloc.init
    cut.lineBreakMode = 4
    cut.allowsDefaultTighteningForTruncation = false
    lines = code.lines.map((tokens, i) => {
      // JXA bridges no initWithString: here: the text is appended, then each piece coloured.
      const text = $.NSMutableAttributedString.alloc.init
      const add = (piece, ink) => {
        const at = text.length
        text.mutableString.appendString($(piece))
        text.addAttributeValueRange($.NSForegroundColorAttributeName, ink, $.NSMakeRange(at, piece.length))
      }
      add(String(code.first + i).padStart(gutter) + '  ', $.NSColor.tertiaryLabelColor)
      for (const [kind, piece] of tokens) add(piece, inks[kind] || inks[''])
      if (tokens.length === 0) add(' ', inks[''])
      text.addAttributeValueRange($.NSFontAttributeName, mono, $.NSMakeRange(0, text.length))
      text.addAttributeValueRange($.NSParagraphStyleAttributeName, cut, $.NSMakeRange(0, text.length))
      const field = $.NSTextField.labelWithAttributedString(text)
      field.maximumNumberOfLines = 1
      if (code.first + i === code.mark) {
        field.drawsBackground = true
        field.backgroundColor = $.NSColor.colorWithWhiteAlpha(1, 0.12)
      }
      return field
    })
    const widest = lines.reduce((most, field) => Math.max(most, field.sizeThatFits($.NSMakeSize(10000, 100)).width), 0)
    width = Math.round(Math.min(Math.max(widest + inset * 2, 280), largest * 1.6))
    height = lines.reduce((sum, field) => sum + Math.ceil(field.sizeThatFits($.NSMakeSize(10000, 100)).height), 0) + inset * 2
  }
  if (!folder && !code) {
    const thumbnail = $.QLThumbnailImageCreate($.kCFAllocatorDefault, url, $.CGSizeMake(largest * scale, largest * scale), $())
    if (thumbnail && !(thumbnail.isNil && thumbnail.isNil())) {
      image = $.NSImage.alloc.initWithCGImageSize(thumbnail, $.NSZeroSize)
      width = image.size.width / scale
      height = image.size.height / scale
    }
  }
  if (!code && (image.isNil() || width === 0)) {
    image = $.NSWorkspace.sharedWorkspace.iconForFile(path)
    width = height = folder ? 64 : 128
    image.size = $.NSMakeSize(width, height)
  }

  // The lines under it.
  const name = ObjC.unwrap(files.displayNameAtPath(path))
  const details = []
  // A language's name over the system's kind, which may be another's (a .ts is a video's to it).
  const kind = value($.NSURLLocalizedTypeDescriptionKey)
  if (code) details.push(code.language)
  else if (!kind.isNil()) details.push(ObjC.unwrap(kind))
  let entries = []
  if (folder) {
    const listed = files.contentsOfDirectoryAtPathError(path, $())
    if (!listed.isNil()) {
      entries = ObjC.unwrap(listed.sortedArrayUsingSelector('localizedStandardCompare:')).map(entry => ObjC.unwrap(entry)).filter(entry => !entry.startsWith('.'))
      details.push(entries.length === 1 ? '1 item' : entries.length + ' items')
    }
  } else {
    const size = value($.NSURLFileSizeKey)
    if (!size.isNil()) details.push(ObjC.unwrap($.NSByteCountFormatter.stringFromByteCountCountStyle(size.longLongValue, 0)))
    if (code) details.push(code.count === 1 ? '1 line' : code.count + ' lines')
  }
  const modified = value($.NSURLContentModificationDateKey)
  if (!modified.isNil()) {
    const ago = $.NSRelativeDateTimeFormatter.alloc.init
    details.push(ObjC.unwrap(ago.localizedStringForDateRelativeToDate(modified, $.NSDate.date)))
  }
  const home = ObjC.unwrap($.NSHomeDirectory())
  let where = ObjC.unwrap($(path).stringByDeletingLastPathComponent)
  if (where === home || where.startsWith(home + '/')) where = '~' + where.slice(home.length)

  const pad = 12
  const gap = 18
  const inner = Math.max(width, 280)
  const label = (text, font, color, lines) => {
    const field = $.NSTextField.labelWithString($(text))
    field.font = font
    field.textColor = color
    field.lineBreakMode = lines > 1 ? 0 : 5
    if (lines > 1) field.maximumNumberOfLines = lines
    field.preferredMaxLayoutWidth = inner
    const fit = field.sizeThatFits($.NSMakeSize(inner, 1000))
    field.frame = $.NSMakeRect(0, 0, inner, Math.ceil(fit.height))
    return field
  }
  const rows = []
  rows.push(label(name, $.NSFont.boldSystemFontOfSize(13), $.NSColor.labelColor, 2))
  if (details.length > 0) rows.push(label(details.join(' · '), $.NSFont.systemFontOfSize(11), $.NSColor.secondaryLabelColor, 1))
  if (folder && entries.length > 0) {
    const shown = entries.slice(0, 10).map(entry => {
      const inside = Ref()
      files.fileExistsAtPathIsDirectory(path + '/' + entry, inside)
      return entry + (inside[0] ? '/' : '')
    })
    if (entries.length > shown.length) shown.push('…')
    rows.push(label(shown.join('\n'), $.NSFont.monospacedSystemFontOfSizeWeight(11, 0), $.NSColor.secondaryLabelColor, shown.length))
  }
  rows.push(label(where, $.NSFont.systemFontOfSize(11), $.NSColor.tertiaryLabelColor, 1))
  const hint = read('QUICK_PEEK_HINT')
  if (hint) rows.push(label(hint, $.NSFont.systemFontOfSize(10), $.NSColor.tertiaryLabelColor, 1))

  // Puts the picture on the pasteboard at its full size, not the thumbnail, as PNG, which every app
  // pastes: a PNG's own bytes, any other format drawn again, turned the way its EXIF says.
  const copy = () => {
    let png = $.NSData.dataWithContentsOfFile(path)
    if (png.isNil() || png.length < 4) return false
    const isPng = ObjC.unwrap(png.subdataWithRange($.NSMakeRange(0, 4)).base64EncodedStringWithOptions(0)) === 'iVBORw=='
    // Decoded before the pasteboard is cleared, a PNG too: a broken file leaves what was on it.
    const whole = $.NSImage.alloc.initWithData(png)
    if (whole.isNil()) return false
    const pixels = whole.TIFFRepresentation
    if (pixels.isNil()) return false
    if (!isPng) {
      const bitmap = $.NSBitmapImageRep.imageRepWithData(pixels)
      if (bitmap.isNil()) return false
      png = bitmap.representationUsingTypeProperties(4, $({}))
      if (png.isNil()) return false
    }
    const board = $.NSPasteboard.generalPasteboard
    board.clearContents
    return !!board.setDataForType(png, 'public.png')
  }
  const canCopy = read('QUICK_PEEK_COPY') === '1'
  const buttonHeight = 26
  const bar = canCopy ? buttonHeight + 10 : 0

  const spacing = 3
  const texts = rows.reduce((sum, row) => sum + row.frame.size.height, 0) + spacing * (rows.length - 1)
  const outer = { width: inner + pad * 2, height: pad + bar + height + 10 + texts + pad }
  const top = area.origin.y + area.size.height
  const right = area.origin.x + area.size.width
  // Above the pointer and to its right; under it, or to its left, where there is no room: never
  // over the pointer, which stays on the terminal.
  let x = mouse.x + gap
  let y = mouse.y + gap
  if (y + outer.height > top) y = mouse.y - gap - outer.height
  if (x + outer.width > right) x = mouse.x - gap - outer.width
  x = Math.max(area.origin.x, Math.min(x, right - outer.width))
  y = Math.max(area.origin.y, Math.min(y, top - outer.height))

  // Borderless and non-activating; over every app window, on every space, full-screen ones too.
  const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(x, y, outer.width, outer.height), 128, 2, false)
  panel.level = 25
  panel.ignoresMouseEvents = !canCopy
  panel.hasShadow = true
  panel.opaque = false
  panel.backgroundColor = $.NSColor.clearColor
  panel.collectionBehavior = 1 | 16 | 256
  panel.appearance = $.NSAppearance.appearanceNamed('NSAppearanceNameVibrantDark')
  const backdrop = $.NSVisualEffectView.alloc.initWithFrame($.NSMakeRect(0, 0, outer.width, outer.height))
  backdrop.material = 13
  backdrop.state = 1
  backdrop.wantsLayer = true
  backdrop.layer.cornerRadius = 10
  backdrop.layer.masksToBounds = true
  // AppKit counts from the bottom: the button first, the lines, the picture over them. The button is
  // a box the loop below hits by hand: an NSButton needs a target, and JXA gives it none here.
  const IDLE = $.NSColor.colorWithWhiteAlpha(1, 0.12)
  const HOT = $.NSColor.colorWithWhiteAlpha(1, 0.28)
  let button
  if (canCopy) {
    const text = $.NSTextField.labelWithString($('Copy'))
    text.font = $.NSFont.systemFontOfSize(12)
    text.textColor = $.NSColor.labelColor
    // As wide as the widest label it takes: it does not grow under the pointer.
    let widest = 0
    let tall = 0
    for (const word of ['Copied', 'Failed', 'Copy']) {
      text.stringValue = word
      const fit = text.sizeThatFits($.NSMakeSize(10000, 100))
      widest = Math.max(widest, Math.ceil(fit.width))
      tall = Math.max(tall, Math.ceil(fit.height))
    }
    const box = $.NSBox.alloc.initWithFrame($.NSMakeRect(pad, pad, widest + 20, buttonHeight))
    box.boxType = 4
    box.titlePosition = 0
    box.borderWidth = 0
    box.cornerRadius = 6
    box.fillColor = IDLE
    box.contentViewMargins = $.NSMakeSize(0, 0)
    text.frame = $.NSMakeRect(10, Math.floor((buttonHeight - tall) / 2), widest, tall)
    box.addSubview(text)
    backdrop.addSubview(box)
    button = { box, text, x: x + pad, y: y + pad, width: widest + 20, height: buttonHeight }
  }
  let at = pad + bar
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    row.frame = $.NSMakeRect(pad, at, inner, row.frame.size.height)
    backdrop.addSubview(row)
    at += row.frame.size.height + spacing
  }
  at += 10 - spacing
  const frame = $.NSMakeRect(pad + Math.round((inner - width) / 2), at, width, height)
  if (code) {
    // The lines on a darker plate, top first, each cut where the plate ends. A custom box paints
    // it: a layer's colour, a CGColor, crashes JXA.
    const plate = $.NSBox.alloc.initWithFrame(frame)
    plate.boxType = 4
    plate.titlePosition = 0
    plate.borderWidth = 0
    plate.cornerRadius = 6
    plate.fillColor = $.NSColor.colorWithWhiteAlpha(0, 0.3)
    plate.contentViewMargins = $.NSMakeSize(0, 0)
    let top = height - inset
    for (const field of lines) {
      const tall = Math.ceil(field.sizeThatFits($.NSMakeSize(10000, 100)).height)
      top -= tall
      field.frame = $.NSMakeRect(inset, top, width - inset * 2, tall)
      plate.addSubview(field)
    }
    backdrop.addSubview(plate)
  } else {
    const view = $.NSImageView.alloc.initWithFrame(frame)
    view.image = image
    view.imageScaling = 3
    backdrop.addSubview(view)
  }
  panel.contentView = backdrop
  if (read('QUICK_PEEK_DRY') === '1') { say('dry ' + Math.round(outer.width) + 'x' + Math.round(outer.height) + ' ' + rows.length + ' rows' + (canCopy ? ' copy' : '')); return }
  panel.orderFrontRegardless
  say('shown')
  // A pointer that leaves the terminal says nothing to it: the window also ends when another app
  // comes to the front, or the pointer goes rows away from the path.
  const app = $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier
  const end = Date.now() + (Number(read('QUICK_PEEK_LIFE')) || 60) * 1000
  const within = (spot, box) => spot.x >= box.x && spot.x < box.x + box.width && spot.y >= box.y && spot.y < box.y + box.height
  // With the button the pointer may go from the path to the window: it ends away from both.
  const slack = 30
  const reach = { x: Math.min(x, mouse.x) - slack, y: Math.min(y, mouse.y) - slack }
  reach.width = Math.max(x + outer.width, mouse.x) + slack - reach.x
  reach.height = Math.max(y + outer.height, mouse.y) + slack - reach.y
  const whole = { x, y, width: outer.width, height: outer.height }
  let isLit = false
  let isPressed = false
  let said = 0
  while (canCopy && Date.now() < end) {
    // Never finishLaunching: it makes this program the active app, and the terminal loses the focus.
    const event = $.NSApplication.sharedApplication.nextEventMatchingMaskUntilDateInModeDequeue(0xFFFFFFFF, $.NSDate.dateWithTimeIntervalSinceNow(0.05), $.NSDefaultRunLoopMode, true)
    const spot = $.NSEvent.mouseLocation
    const isOver = within(spot, button)
    if (isOver !== isLit) {
      button.box.fillColor = isOver ? HOT : IDLE
      isLit = isOver
    }
    // JXA bridges an event's type as a string: 1, the left button down; 2, up.
    const type = event.isNil() ? 0 : Number(event.type)
    if (type === 1) isPressed = isOver
    else if (type === 2) {
      if (isPressed && isOver) button.text.stringValue = copy() ? 'Copied' : 'Failed'
      isPressed = false
    } else if (type !== 0) $.NSApplication.sharedApplication.sendEvent(event)
    if (!within(spot, reach) || $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== app) return
    if (Date.now() - said >= 100) {
      said = Date.now()
      say(within(spot, whole) ? 'in' : '.')
    }
  }
  while (Date.now() < end) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1))
    if (Math.abs($.NSEvent.mouseLocation.y - mouse.y) > 120 || $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== app) return
    say('.')
  }
}
`

/**
 * Windows: the window, in C#, which `WINDOWS` compiles once into an exe. A Windows Forms tool window,
 * never activated, the pointer passing through it. A file of code or text shows its lines,
 * coloured, numbered, the one the path names lit; any other file the shell's thumbnail (a video's
 * frame, an image, a document's first page; a PDF's first page, which `WINDOWS` renders), else its
 * icon; a folder its icon and its first entries. Under it, the name, the kind and size as the shell
 * words them (a language's name, and its lines, for code), the date in the regional format, and
 * where it is. Sizes in pixels at 96 DPI, scaled to the screen's.
 */
export const WINDOWS_TYPES = String.raw`
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public class QuickPeekWindow : Form {
  // The colours of a token's kind (code.ts's Kind), on the window's dark backdrop.
  static readonly Dictionary<string, Color> Palette = new Dictionary<string, Color> {
    { "k", Hex("569CD6") }, { "s", Hex("CE9178") }, { "n", Hex("B5CEA8") }, { "c", Hex("6A9955") },
    { "t", Hex("4EC9B0") }, { "a", Hex("9CDCFE") }, { "f", Hex("DCDCAA") }, { "", Hex("D4D4D4") }
  };
  static readonly Color Backdrop = Color.FromArgb(32, 32, 32);
  static readonly Color Plate = Color.FromArgb(21, 21, 21);
  static readonly Color Lit = Color.FromArgb(48, 48, 48);
  static readonly Color Primary = Color.FromArgb(242, 242, 242);
  static readonly Color Secondary = Color.FromArgb(166, 166, 166);
  static readonly Color Tertiary = Color.FromArgb(112, 112, 112);
  const TextFormatFlags Plain = TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
  const TextFormatFlags Line = Plain | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis;

  class Row { public string Text; public Font Font; public Color Color; public TextFormatFlags Flags; public int Before; public Rectangle Bounds; }

  static float scale = 1;
  readonly List<Row> rows = new List<Row>();
  readonly List<string[][]> lines = new List<string[][]>();
  Image picture;
  Rectangle pictureAt;
  Rectangle plateAt;
  Font mono;
  float advance;
  int lineHeight;
  int first;
  int mark;
  int gutter;
  Point pointer;

  static Color Hex (string hex) { return Color.FromArgb(255, Color.FromArgb(Convert.ToInt32(hex, 16))); }
  static int S (double pixels) { return (int)Math.Round(pixels * scale); }

  // Makes the program aware of each screen's scale, so the window is drawn sharp at its pixels, and
  // says the largest side, in pixels, its picture may have by the pointer.
  public static int Prepare () {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
    Point at = Cursor.Position;
    try {
      uint x, y;
      if (GetDpiForMonitor(MonitorFromPoint(at, 2), 0, out x, out y) == 0) scale = x / 96f;
    } catch (DllNotFoundException) { } catch (EntryPointNotFoundException) { }
    Rectangle area = Screen.FromPoint(at).WorkingArea;
    int size;
    if (!int.TryParse(Environment.GetEnvironmentVariable("QUICK_PEEK_SIZE"), out size)) size = 360;
    return (int)Math.Min(S(size), Math.Min(area.Width * 0.5, area.Height * 0.5));
  }

  // Shows path till it ends; page, a PDF's first page, is its picture.
  public static int Run (string path, Image page) {
    int largest = Prepare();
    // What goes wrong laying out this path (gone as it is read, a path too long) is this path's:
    // the next one may show.
    QuickPeekWindow window;
    try {
      window = new QuickPeekWindow(path, page, largest);
    } catch (Exception error) {
      Say("skip: " + error.Message);
      return 0;
    }
    if (Environment.GetEnvironmentVariable("QUICK_PEEK_DRY") == "1") {
      Say("dry " + (int)Math.Round(window.Width / scale) + "x" + (int)Math.Round(window.Height / scale) + " " + window.rows.Count + " rows");
      return 0;
    }
    Application.Run(window);
    return 0;
  }

  QuickPeekWindow (string path, Image page, int largest) {
    bool folder = Directory.Exists(path);
    pointer = Cursor.Position;
    Rectangle area = Screen.FromPoint(pointer).WorkingArea;
    int pad = S(12), gap = S(18), inset = S(8);
    // Cascadia Mono where it is installed (a font missing is another's, named so), else Consolas.
    mono = new Font("Cascadia Mono", 12 * scale, GraphicsUnit.Pixel);
    if (mono.Name != "Cascadia Mono") mono = new Font("Consolas", 12 * scale, GraphicsUnit.Pixel);
    Font name = new Font("Segoe UI Semibold", 14 * scale, GraphicsUnit.Pixel);
    Font small = new Font("Segoe UI", 12 * scale, GraphicsUnit.Pixel);
    Font smaller = new Font("Segoe UI", 11 * scale, GraphicsUnit.Pixel);

    // The picture: a text file's lines; else the page given, or the shell's thumbnail; else its icon.
    string json = Environment.GetEnvironmentVariable("QUICK_PEEK_CODE");
    string language = null;
    int count = 0;
    int width = 0, height = 0;
    if (!string.IsNullOrEmpty(json)) {
      Dictionary<string, object> code = (Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(json);
      language = (string)code["language"];
      count = Convert.ToInt32(code["count"]);
      first = Convert.ToInt32(code["first"]);
      mark = Convert.ToInt32(code["mark"]);
      foreach (object line in (object[])code["lines"]) {
        List<string[]> tokens = new List<string[]>();
        foreach (object token in (object[])line) {
          object[] pair = (object[])token;
          tokens.Add(new string[] { (string)pair[0], (string)pair[1] });
        }
        lines.Add(tokens.ToArray());
      }
      // A monospaced font: a piece is as wide as its letters.
      advance = TextRenderer.MeasureText(new string('0', 100), mono, Size.Empty, Plain).Width / 100f;
      lineHeight = TextRenderer.MeasureText("Ag", mono, Size.Empty, Plain).Height + S(2);
      gutter = (first + lines.Count - 1).ToString().Length;
      int widest = 0;
      foreach (string[][] tokens in lines) {
        int letters = gutter + 2;
        foreach (string[] token in tokens) letters += token[1].Length;
        widest = Math.Max(widest, (int)Math.Ceiling(letters * advance));
      }
      width = (int)Math.Min(Math.Max(widest + inset * 2, S(280)), largest * 1.6);
      height = lines.Count * lineHeight + inset * 2;
    } else {
      picture = page;
      if (picture == null && !folder) picture = ShellImage(path, largest, 0x8 | 0x1);
      if (picture != null) {
        double fit = Math.Min(1.0, (double)largest / Math.Max(picture.Width, picture.Height));
        width = Math.Max(1, (int)(picture.Width * fit));
        height = Math.Max(1, (int)(picture.Height * fit));
      } else {
        width = height = S(folder ? 64 : 128);
        picture = ShellImage(path, width, 0x4);
      }
    }

    // The lines under it.
    List<string> details = new List<string>();
    ShFileInfo info = new ShFileInfo();
    SHGetFileInfo(path, 0, ref info, (uint)Marshal.SizeOf(info), 0x200 | 0x400);
    // A language's name over the shell's kind, which may be another's (a .ts is a video's to it).
    if (language != null) details.Add(language);
    else if (!string.IsNullOrEmpty(info.szTypeName)) details.Add(info.szTypeName);
    List<string> entries = new List<string>();
    if (folder) {
      try {
        // Each entry as the listing gives it, its attributes with it: no call more to the disk for
        // each. All of them, as the count and the order the window shows need them.
        foreach (FileSystemInfo entry in new DirectoryInfo(path).EnumerateFileSystemInfos()) {
          FileAttributes attributes = entry.Attributes;
          if (entry.Name.StartsWith(".") || (attributes & FileAttributes.Hidden) != 0) continue;
          entries.Add(entry.Name + ((attributes & FileAttributes.Directory) != 0 ? "\\" : ""));
        }
        entries.Sort(StrCmpLogicalW);
        details.Add(entries.Count == 1 ? "1 item" : entries.Count + " items");
      } catch (Exception) { }
    } else {
      StringBuilder size = new StringBuilder(32);
      StrFormatByteSizeW(new FileInfo(path).Length, size, size.Capacity);
      details.Add(size.ToString());
      if (language != null) details.Add(count == 1 ? "1 line" : count + " lines");
    }
    details.Add((folder ? Directory.GetLastWriteTime(path) : File.GetLastWriteTime(path)).ToString("g"));
    string home = (Environment.GetEnvironmentVariable("USERPROFILE") ?? "").TrimEnd('\\');
    string where = Path.GetDirectoryName(path) ?? path;
    if (home.Length > 0 && (where.Equals(home, StringComparison.OrdinalIgnoreCase) || where.StartsWith(home + "\\", StringComparison.OrdinalIgnoreCase))) where = "~" + where.Substring(home.Length);

    int inner = Math.Max(width, S(280));
    string shown = string.IsNullOrEmpty(info.szDisplayName) ? Path.GetFileName(path.TrimEnd('\\')) : info.szDisplayName;
    AddRow(string.IsNullOrEmpty(shown) ? path : shown, name, Primary, Plain | TextFormatFlags.WordBreak | TextFormatFlags.EndEllipsis, 0, inner, 2);
    AddRow(string.Join(" · ", details.ToArray()), small, Secondary, Line, S(3), inner, 1);
    if (folder) {
      for (int i = 0; i < entries.Count && i < 10; i++) AddRow(entries[i], mono, Secondary, Line, i == 0 ? S(3) : 0, inner, 1);
      if (entries.Count > 10) AddRow("…", mono, Secondary, Line, 0, inner, 1);
    }
    AddRow(where, small, Tertiary, Plain | TextFormatFlags.SingleLine | TextFormatFlags.PathEllipsis, S(3), inner, 1);
    string hint = Environment.GetEnvironmentVariable("QUICK_PEEK_HINT");
    if (!string.IsNullOrEmpty(hint)) AddRow(hint, smaller, Tertiary, Line, S(3), inner, 1);

    // Top to bottom: the picture, then the lines.
    Rectangle at = new Rectangle(pad + (inner - width) / 2, pad, width, height);
    if (language != null) plateAt = at; else pictureAt = at;
    int top = pad + height + S(10);
    foreach (Row row in rows) {
      top += row.Before;
      row.Bounds = new Rectangle(pad, top, inner, row.Bounds.Height);
      top += row.Bounds.Height;
    }
    Size outer = new Size(inner + pad * 2, top + pad);

    // Above the pointer and to its right; under it, or to its left, where there is no room: never
    // over the pointer, which stays on the terminal.
    int left = pointer.X + gap;
    int over = pointer.Y - gap - outer.Height;
    if (over < area.Top) over = pointer.Y + gap;
    if (left + outer.Width > area.Right) left = pointer.X - gap - outer.Width;
    left = Math.Max(area.Left, Math.Min(left, area.Right - outer.Width));
    over = Math.Max(area.Top, Math.Min(over, area.Bottom - outer.Height));

    FormBorderStyle = FormBorderStyle.None;
    ShowInTaskbar = false;
    TopMost = true;
    StartPosition = FormStartPosition.Manual;
    AutoScaleMode = AutoScaleMode.None;
    Bounds = new Rectangle(left, over, outer.Width, outer.Height);
    BackColor = Backdrop;
    DoubleBuffered = true;
    // Layered, so the pointer passes through it to the terminal; unseen till it is painted, so
    // the screen never shows it blank.
    Opacity = 0;
  }

  void AddRow (string text, Font font, Color color, TextFormatFlags flags, int before, int width, int most) {
    int tall = TextRenderer.MeasureText(text, font, new Size(width, int.MaxValue), flags).Height;
    int line = TextRenderer.MeasureText("Ag", font, Size.Empty, Plain).Height;
    Row row = new Row();
    row.Text = text;
    row.Font = font;
    row.Color = color;
    row.Flags = flags;
    row.Before = before;
    row.Bounds = new Rectangle(0, 0, width, Math.Min(tall, line * most));
    rows.Add(row);
  }

  // Never activated; a tool window (no taskbar button, no Alt+Tab), topmost, the pointer passing
  // through it; a shadow around it.
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams p = base.CreateParams;
      p.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008 | 0x00000020;
      p.ClassStyle |= 0x00020000;
      return p;
    }
  }

  protected override void OnHandleCreated (EventArgs e) {
    base.OnHandleCreated(e);
    // Rounded corners, where the system draws them (Windows 11).
    int round = 2;
    try { DwmSetWindowAttribute(Handle, 33, ref round, 4); } catch (Exception) { }
  }

  protected override void OnShown (EventArgs e) {
    base.OnShown(e);
    Update();
    Opacity = 0.98;
    Say("shown");
    // A pointer that leaves the terminal says nothing to it: the window also ends when another
    // window comes to the front, or the pointer goes rows away from the path.
    IntPtr front = GetForegroundWindow();
    int life;
    if (!int.TryParse(Environment.GetEnvironmentVariable("QUICK_PEEK_LIFE"), out life)) life = 60;
    DateTime end = DateTime.Now.AddSeconds(life);
    Timer beat = new Timer();
    beat.Interval = 100;
    beat.Tick += delegate {
      if (DateTime.Now > end || Math.Abs(Cursor.Position.Y - pointer.Y) > S(120) || GetForegroundWindow() != front || !Say(".")) Close();
    };
    beat.Start();
  }

  protected override void OnPaint (PaintEventArgs e) {
    Graphics g = e.Graphics;
    g.SmoothingMode = SmoothingMode.AntiAlias;
    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
    if (lines.Count > 0) {
      // The lines on a darker plate, top first, each cut where the plate ends.
      using (GraphicsPath plate = Rounded(plateAt, S(6))) using (SolidBrush fill = new SolidBrush(Plate)) g.FillPath(fill, plate);
      int inset = S(8);
      int right = plateAt.Right - inset;
      int top = plateAt.Y + inset;
      for (int i = 0; i < lines.Count; i++) {
        int number = first + i;
        if (number == mark) using (SolidBrush lit = new SolidBrush(Lit)) g.FillRectangle(lit, plateAt.X + inset, top, plateAt.Width - inset * 2, lineHeight);
        float x = Piece(g, number.ToString().PadLeft(gutter) + "  ", Tertiary, plateAt.X + inset, top, right);
        foreach (string[] token in lines[i]) {
          Color ink;
          if (!Palette.TryGetValue(token[0], out ink)) ink = Palette[""];
          x = Piece(g, token[1], ink, x, top, right);
        }
        top += lineHeight;
      }
    } else if (picture != null) {
      g.DrawImage(picture, pictureAt);
    }
    foreach (Row row in rows) TextRenderer.DrawText(g, row.Text, row.Font, row.Bounds, row.Color, row.Flags);
  }

  // Draws text at x, ending in an ellipsis where the plate ends; says where the next piece starts.
  float Piece (Graphics g, string text, Color color, float x, int top, int right) {
    if (x >= right || text.Length == 0) return x;
    int at = (int)Math.Round(x);
    TextRenderer.DrawText(g, text, mono, new Rectangle(at, top, right - at, lineHeight), color, Line);
    return x + text.Length * advance;
  }

  static GraphicsPath Rounded (Rectangle r, int radius) {
    GraphicsPath path = new GraphicsPath();
    int d = radius * 2;
    path.AddArc(r.X, r.Y, d, d, 180, 90);
    path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
    path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    path.CloseFigure();
    return path;
  }

  // Says a line to the one reading; false once nobody reads.
  static bool Say (string text) {
    try {
      Console.Out.WriteLine(text);
      Console.Out.Flush();
      return true;
    } catch (IOException) {
      return false;
    }
  }

  // The shell's picture of path, side pixels at most: flags ask for a thumbnail (0x8) or the icon (0x4).
  static Bitmap ShellImage (string path, int side, int flags) {
    IShellItemImageFactory factory;
    try { SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out factory); } catch (Exception) { return null; }
    try {
      IntPtr handle;
      ShSize size;
      size.cx = side;
      size.cy = side;
      if (factory.GetImage(size, flags, out handle) != 0 || handle == IntPtr.Zero) return null;
      try { return WithAlpha(handle); } finally { DeleteObject(handle); }
    } finally {
      Marshal.ReleaseComObject(factory);
    }
  }

  // A bitmap of the shell's with its transparency kept; one with no alpha at all is opaque. Copied a
  // row at a time: the shell's are often bottom-up, their stride negative.
  static Bitmap WithAlpha (IntPtr handle) {
    using (Bitmap plain = Image.FromHbitmap(handle)) {
      if (Image.GetPixelFormatSize(plain.PixelFormat) < 32) return new Bitmap(plain);
      Rectangle all = new Rectangle(0, 0, plain.Width, plain.Height);
      Bitmap kept = new Bitmap(plain.Width, plain.Height, PixelFormat.Format32bppArgb);
      BitmapData from = plain.LockBits(all, ImageLockMode.ReadOnly, plain.PixelFormat);
      BitmapData to = kept.LockBits(all, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      bool hasAlpha = false;
      try {
        byte[] row = new byte[plain.Width * 4];
        for (int y = 0; y < plain.Height; y++) {
          Marshal.Copy(IntPtr.Add(from.Scan0, y * from.Stride), row, 0, row.Length);
          for (int i = 3; i < row.Length && !hasAlpha; i += 4) hasAlpha = row[i] != 0;
          Marshal.Copy(row, 0, IntPtr.Add(to.Scan0, y * to.Stride), row.Length);
        }
      } finally {
        plain.UnlockBits(from);
        kept.UnlockBits(to);
      }
      if (hasAlpha) return kept;
      kept.Dispose();
      return new Bitmap(plain);
    }
  }

  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage (ShSize size, int flags, out IntPtr bitmap); }
  [StructLayout(LayoutKind.Sequential)]
  struct ShSize { public int cx; public int cy; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct ShFileInfo {
    public IntPtr hIcon;
    public int iIcon;
    public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName;
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName (string path, IntPtr context, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItemImageFactory item);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SHGetFileInfo (string path, uint attributes, ref ShFileInfo info, uint size, uint flags);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr StrFormatByteSizeW (long size, StringBuilder buffer, int length);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern int StrCmpLogicalW (string a, string b);
  [DllImport("gdi32.dll")]
  static extern bool DeleteObject (IntPtr handle);
  [DllImport("user32.dll")]
  static extern IntPtr GetForegroundWindow ();
  [DllImport("user32.dll")]
  static extern bool SetProcessDpiAwarenessContext (IntPtr context);
  [DllImport("user32.dll")]
  static extern bool SetProcessDPIAware ();
  [DllImport("user32.dll")]
  static extern IntPtr MonitorFromPoint (Point point, uint flags);
  [DllImport("shcore.dll")]
  static extern int GetDpiForMonitor (IntPtr monitor, int kind, out uint x, out uint y);
  [DllImport("dwmapi.dll")]
  static extern int DwmSetWindowAttribute (IntPtr window, int attribute, ref int value, int size);
}

// The window started on its own, no PowerShell: the path told in QUICK_PEEK_FILE.
public static class QuickPeekMain {
  [STAThread]
  public static int Main () {
    string path;
    try {
      path = Path.GetFullPath(Environment.GetEnvironmentVariable("QUICK_PEEK_FILE"));
    } catch (Exception error) {
      // A path it cannot take (too long, a character Windows refuses) is this path's.
      Console.Out.WriteLine("skip: " + error.Message);
      return 0;
    }
    if (!File.Exists(path) && !Directory.Exists(path)) {
      Console.Out.WriteLine("skip: not there");
      return 0;
    }
    try {
      return QuickPeekWindow.Run(path, null);
    } catch (Exception error) {
      Console.Out.WriteLine("error: " + error.Message);
      return 1;
    }
  }
}
`

/**
 * Windows: PowerShell, which compiles the window (`WINDOWS_TYPES`, told in QUICK_PEEK_TYPES: too
 * long for a command line) once into an exe (QUICK_PEEK_ASSEMBLY, named by the source's hash in a
 * folder of the user's own) and reports the digest of the bytes it compiled. Later hovers can
 * start that exe on their own after checking the digest. PowerShell
 * still runs it for a PDF, whose first page it renders with Windows.Data.Pdf, as the shell may
 * have no thumbnail for it, and where the exe may not start. Told no QUICK_PEEK_ASSEMBLY, it keeps
 * no exe: it compiles the window in memory.
 */
export const WINDOWS = String.raw`
$ErrorActionPreference = 'Stop'
# No progress records on stderr; what it says, in UTF-8.
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  # The compiler starts with this environment, and .NET starts none over 64 KB: the C# and the
  # lines are taken out of it, and the lines, which the window reads, put back once it is compiled.
  $types = $env:QUICK_PEEK_TYPES
  $code = $env:QUICK_PEEK_CODE
  $env:QUICK_PEEK_TYPES = $null
  $env:QUICK_PEEK_CODE = $null
  $assembly = $env:QUICK_PEEK_ASSEMBLY
  if ($assembly) {
    try {
      $folder = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($assembly))
      if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { $assembly = $null }
    } catch { $assembly = $null }
  }
  if (-not $assembly) {
    # No folder of the user's own to keep it in: compiled in memory, for this window only.
    Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Web.Extensions -TypeDefinition $types
  } else {
    # The cache is output only. Load the bytes of this compilation, even if a different
    # preview publishes its own build at the same time or the cache cannot be replaced.
    $building = [IO.Path]::Combine($folder.FullName, ([Guid]::NewGuid().ToString('N') + '.exe'))
    try {
      Add-Type -OutputAssembly $building -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Web.Extensions -TypeDefinition $types
      $bytes = [IO.File]::ReadAllBytes($building)
      $null = [Reflection.Assembly]::Load($bytes)
      try {
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $digest = [Convert]::ToBase64String($sha.ComputeHash($bytes)) } finally { $sha.Dispose() }
        Move-Item -LiteralPath $building -Destination $assembly -Force
        [Console]::Out.WriteLine('built ' + $digest)
        # Leave other builds in progress alone.
        Get-ChildItem -LiteralPath $folder.FullName -Filter 'quick-peek-window-*.exe' |
          Where-Object { $_.Name -match '^quick-peek-window-[0-9a-f]{8}\.exe$' -and $_.Name -ne (Split-Path -Leaf $assembly) } |
          Remove-Item -ErrorAction SilentlyContinue
      } catch { } # A cache miss costs another compile, not the window.
    } finally {
      Remove-Item -LiteralPath $building -ErrorAction SilentlyContinue
    }
  }
  $env:QUICK_PEEK_CODE = $code
  # A path it cannot take (too long, a character Windows refuses) is this path's, as one not there.
  try { $path = [IO.Path]::GetFullPath($env:QUICK_PEEK_FILE) } catch { [Console]::Out.WriteLine('skip: ' + $_.Exception.Message); exit 0 }
  if (-not (Test-Path -LiteralPath $path)) { [Console]::Out.WriteLine('skip: not there'); exit 0 }
  $page = $null
  if (-not $env:QUICK_PEEK_CODE -and $path -match '\.pdf$') {
    try {
      $largest = [QuickPeekWindow]::Prepare()
      Add-Type -AssemblyName System.Runtime.WindowsRuntime
      $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
      $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
      $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
      $tasks = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
      $operation = $tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' }
      $action = $tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' }
      # Its first page in 5 seconds in all (QUICK_PEEK_PDF_MS), or none: a large PDF on a network
      # drive shows the shell's thumbnail, and the window comes, so the mod may end it.
      $budget = 5000
      if ($env:QUICK_PEEK_PDF_MS) { $budget = [int]$env:QUICK_PEEK_PDF_MS }
      $clock = [Diagnostics.Stopwatch]::StartNew()
      function Done ($task) {
        if (-not $task.Wait([Math]::Max(0, $budget - $clock.ElapsedMilliseconds))) { throw 'the PDF took too long' }
        $task
      }
      function Wait ($pending, $type) { (Done ($operation.MakeGenericMethod($type).Invoke($null, @($pending)))).Result }
      $file = Wait ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
      $document = Wait ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
      $first = $document.GetPage(0)
      $fit = [Math]::Min($largest / $first.Size.Width, $largest / $first.Size.Height)
      $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
      $options.DestinationWidth = [uint32][Math]::Max(1, $first.Size.Width * $fit)
      $options.DestinationHeight = [uint32][Math]::Max(1, $first.Size.Height * $fit)
      $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      $null = Done ($action.Invoke($null, @($first.RenderToStreamAsync($stream, $options))))
      $stream.Seek(0)
      $memory = New-Object IO.MemoryStream
      [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream).CopyTo($memory)
      $memory.Position = 0
      $page = [System.Drawing.Image]::FromStream($memory)
    } catch {
      # A PDF it cannot read shows the shell's thumbnail, or its icon.
      $page = $null
    }
  }
  exit ([QuickPeekWindow]::Run($path, $page))
} catch {
  [Console]::Out.WriteLine('error: ' + $_.Exception.Message)
  exit 1
}
`

/** The name an exe compiled from `sources` takes: their hash, so new ones compile anew. */
export function buildName (...sources: string[]) {
  return `quick-peek-window-${fingerprint(sources.join('\u0000'))}.exe`
}

/**
 * The name the compiled window takes: from its C# and the script that compiles it, whose options
 * (the assemblies it references, the kind of program) make the exe as much as the C# does.
 */
export const WINDOWS_BUILD = buildName(WINDOWS_TYPES, WINDOWS)

const encodedCache = new Map<string, string>()

/** A PowerShell script as `-EncodedCommand` takes it: UTF-16LE, base64. */
export function encodedCommand (script: string) {
  const cached = encodedCache.get(script)
  if (cached !== undefined) return cached
  const bytes = new Uint8Array(script.length * 2)
  for (let i = 0; i < script.length; i++) {
    const code = script.charCodeAt(i)
    bytes[i * 2] = code & 0xff
    bytes[i * 2 + 1] = code >> 8
  }
  const encoded = bytes.toBase64()
  encodedCache.set(script, encoded)
  return encoded
}

/**
 * How PowerShell runs one of these scripts: no profile, no prompts, no script policy in the way,
 * in a single-threaded apartment, as Windows Forms and the shell's objects need. Started by its
 * full path in `root` (the Windows folder): by its name, Windows looks for it first in the folder
 * the program starts in, the project's, where any `powershell.exe` would run instead.
 */
export const powershell = (script: string, root = 'C:\\Windows') => [`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand(script)]

// Compile the shell helper in memory. An existing DLL in the temp folder is not trusted.
const SHELL_HELPER = String.raw`
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class QuickPeekShell {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHParseDisplayName(string name, IntPtr context, out IntPtr list, uint asked, out uint found);
  [DllImport("shell32.dll")] static extern int SHOpenFolderAndSelectItems(IntPtr folder, uint count, IntPtr[] items, uint flags);
  [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr memory);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int how);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr process);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool isAttached);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  public static int Select (string path) {
    IntPtr list; uint found;
    int result = SHParseDisplayName(path, IntPtr.Zero, out list, 0, out found);
    if (result != 0) return result;
    try { return SHOpenFolderAndSelectItems(list, 0, null, 0); } finally { CoTaskMemFree(list); }
  }
  public static bool IsVisible (IntPtr window) { return IsWindowVisible(window); }
  // Shown without waiting on the window's thread, which may hang. Windows lets only the program in
  // front bring another window in front: this one borrows its input for that moment.
  public static bool Show (IntPtr window) {
    if (IsHungAppWindow(window)) return false;
    ShowWindowAsync(window, IsIconic(window) ? 9 : 5);
    IntPtr front = GetForegroundWindow();
    if (front != window) {
      uint mine = GetCurrentThreadId();
      uint theirs = front == IntPtr.Zero ? 0 : GetWindowThreadProcessId(front, IntPtr.Zero);
      bool isAttached = theirs != 0 && theirs != mine && AttachThreadInput(mine, theirs, true);
      try { BringWindowToTop(window); SetForegroundWindow(window); } finally { if (isAttached) AttachThreadInput(mine, theirs, false); }
    }
    return IsWindowVisible(window);
  }
  // Ends this program after milliseconds, wherever it waits: an Explorer that hangs holds the
  // shell's calls with it.
  public static void Deadline (int milliseconds) {
    Thread thread = new Thread(() => { Thread.Sleep(milliseconds); Process.GetCurrentProcess().Kill(); });
    thread.IsBackground = true;
    thread.Start();
  }
}
`

/** A short name for `text`, the same while it is: FNV-1a, 32 bits, in hex. */
function fingerprint (text: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0')
}

// Explorer is not started: `explorer.exe <path>` hands the window to a new Explorer process
// (`/factory,{75dff2b7-…}`) that stays when the window is closed, ~170 MB each, one more per click,
// and its window may come up hidden. The shell that runs is asked instead: a folder is opened by
// Shell.Application, a path shown selected by SHOpenFolderAndSelectItems, as browsers' "Show in
// folder" does, a file opens with its app. The running shell makes the window with the show flag
// this program was started with, hidden as the engine starts it: that window is then found among
// the shell's and shown, in front.
// Where the shell cannot be asked (PowerShell held to its constrained language, as AppLocker and
// WDAC do; the helper's compiling blocked; no Shell.Application), Explorer is started as before:
// its window shows, and its process stays.
const EXPLORER = String.raw`
$ErrorActionPreference = 'Stop'
$path = $env:QUICK_PEEK_PATH
$isOpening = $env:QUICK_PEEK_OPEN -eq '1'
if ($isOpening -and -not (Test-Path -LiteralPath $path -PathType Container)) { Invoke-Item -LiteralPath $path; exit 0 }
function Start-Explorer {
  $arguments = if ($isOpening) { '"' + $path + '"' } else { '/select,"' + $path + '"' }
  Start-Process (Join-Path $env:SystemRoot 'explorer.exe') -WindowStyle Normal -ArgumentList $arguments
  exit 0
}
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { Start-Explorer }
$source = @'
${SHELL_HELPER}
'@
try {
  Add-Type -TypeDefinition $source
  [QuickPeekShell]::Deadline(15000)
  $shell = New-Object -ComObject Shell.Application
} catch { Start-Explorer }
$folder = if ($isOpening) { $path } else { [IO.Path]::GetDirectoryName($path) }
if (-not $folder) { $folder = $path }
# The shell's windows; none while Explorer is not answering.
function Get-ShellWindows { try { @($shell.Windows()) } catch { @() } }
# The windows there before: the shell may show the path in a new one.
$known = @{}
foreach ($window in Get-ShellWindows) { try { $known[[int64]$window.HWND] = $true } catch { } }
if ($isOpening) { try { $shell.Open($path) } catch { Start-Explorer } }
elseif ([QuickPeekShell]::Select($path) -ne 0) { Start-Explorer }
# The folder as the shell writes it, in full: a path may be written short (C:\Users\JOHNDO~1).
$target = $folder
try { $self = $shell.NameSpace($folder).Self.Path; if ($self) { $target = $self } } catch { }
$target = $target.TrimEnd('\')
# The window shown: a new one of that folder; else one of that folder still hidden; else the one of
# that folder; else, as none is called by that folder after a second, a new one. Shown in two looks
# a tenth of a second apart, as the shell may hide a new window once more while it fills it. A
# window that was there is watched a second, for a new one.
$picked = [IntPtr]::Zero
$shown = 0
for ($i = 0; $i -lt 30; $i++) {
  $best = [IntPtr]::Zero
  $rank = 0
  foreach ($window in Get-ShellWindows) {
    try { $handle = [int64]$window.HWND; $at = [string]$window.Document.Folder.Self.Path } catch { continue }
    $isNew = -not $known.ContainsKey($handle)
    $isThere = $at -and $at.TrimEnd('\') -eq $target
    $score = if ($isThere -and $isNew) { 4 } elseif ($isThere -and -not [QuickPeekShell]::IsVisible([IntPtr]$handle)) { 3 } elseif ($isThere) { 2 } elseif ($isNew -and $i -ge 10) { 1 } else { 0 }
    if ($score -gt $rank) { $best = [IntPtr]$handle; $rank = $score }
  }
  if ($rank -gt 0) {
    if ($best -ne $picked) { $picked = $best; $shown = 0 }
    if ($shown -ge 2 -and -not [QuickPeekShell]::IsVisible($best)) { $shown = 0 }
    if ($shown -lt 2) { if ([QuickPeekShell]::Show($best)) { $shown++ } else { $shown = 0 } }
    if ($shown -ge 2 -and ($rank -eq 4 -or $i -ge 10)) { break }
  }
  Start-Sleep -Milliseconds 100
}
`

/**
 * How Windows' shell is asked for `path`, a Windows path: opened (a folder in a window, a file
 * with its app), or its folder shown with it selected. Through PowerShell, the path in
 * QUICK_PEEK_PATH, so no quoting reaches it.
 */
export function explorer (path: string, isOpening: boolean, root?: string): { argv: string[]; env: Record<string, string> } {
  return {
    argv: powershell(EXPLORER, root),
    env: { QUICK_PEEK_PATH: path, QUICK_PEEK_OPEN: isOpening ? '1' : '0' }
  }
}
