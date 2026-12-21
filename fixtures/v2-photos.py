"""Create licensed synthetic photos with real EXIF capture facts."""
from pathlib import Path
from PIL import Image, ImageDraw, TiffImagePlugin
import sys

root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
R = TiffImagePlugin.IFDRational
count = int(sys.argv[2]) if len(sys.argv) > 2 else 4
late_gps = "--late-gps" in sys.argv[3:]
scale = 2 if "--high-res" in sys.argv[3:] else 1
for i in range(count):
    size = (6400, 2500) if "--panorama" in sys.argv[3:] else (scale * (1800 if i % 2 else 2400), scale * (2400 if i % 2 else 1800))
    image = Image.new("RGB", size, ("#83a9b6","#d6b781","#b7c98a","#b3a2cb")[i % 4])
    draw = ImageDraw.Draw(image)
    draw.rectangle((80*scale,80*scale,image.width-80*scale,image.height-80*scale), outline="#392440", width=30*scale)
    draw.ellipse((200*scale,300*scale,1000*scale,1100*scale), fill=("#ee9366","#efe4bd","#efcbe3","#7cc4b0")[i % 4])
    label = ("Museum entrance","Museum gallery","Walk","Museum Sunday")[i] if count == 4 else f"Capture {i + 1}"
    draw.text((150*scale,150*scale), label, fill="#392440", font_size=90*scale)
    if "--panorama" in sys.argv[3:]:
        draw.line((0, 1200, image.width, 1800), fill="#ee9366", width=80)
        draw.ellipse((4200, 350, 5400, 1550), fill="#efe4bd")
    exif = Image.Exif()
    if count == 4:
        capture = ("2025:02:02" if i == 3 else "2025:02:01") + " 10:0" + str(i) + ":00"
    elif i < 16:
        capture = f"2025:02:01 09:{i:02}:00"
    elif i < 19:
        capture = f"2025:02:01 09:45:0{i - 16}"
    elif i < 30:
        capture = f"2025:02:01 10:{(i - 19) * 4:02}:00"
    elif i < 35:
        capture = f"2025:02:01 14:00:0{i - 30}"
    else:
        capture = f"2025:02:02 09:00:0{i - 35}"
    exif[34665] = {36867: capture, 36881: "+11:00"}
    if i != 2 and not (late_gps and i == 1):
        exif[34853] = {1: "S", 2: (R(37),R(48),R(0)), 3: "E", 4: (R(145),R(0),R(0))}
    image.save(root / f"photo-{i}.jpg", quality=93, exif=exif)
