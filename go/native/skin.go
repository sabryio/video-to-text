// Package native is the adapter that draws the app with MyGo's own toolkit.
// It is the only package that imports the framework.
package native

import (
	"math"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	ink      = s.Hex("#f2f5ff")
	inkMuted = s.RGBA(226, 232, 255, 0.60)
	inkFaint = s.RGBA(226, 232, 255, 0.38)
	hairline = s.RGBA(255, 255, 255, 0.13)
	glass    = s.RGBA(255, 255, 255, 0.055)
	glassTop = s.RGBA(255, 255, 255, 0.10)
	accent   = s.Hex("#7c5cff")
	mint     = s.Hex("#5eead4")
)

func theme() *ui.Theme {
	t := ui.DarkTheme()
	t.Accent = accent
	t.AccentHover = s.Hex("#8f74ff")
	t.AccentPressed = s.Hex("#6a4bf0")
	t.AccentText = s.Hex("#ffffff")
	t.Focus = s.Hex("#a78bfa")
	t.FontSize = 14
	return t
}

var (
	page = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Padding(34, 44), s.Gap(18))

	kicker    = s.Of(s.FontSize(11.5), s.FontWeight(s.Semibold), s.LetterSpacing(1.2), s.TextColor(inkMuted))
	title     = s.Of(s.FontSize(30), s.FontWeight(s.Black), s.LetterSpacing(-0.6), s.TextColor(ink))
	subtitle  = s.Of(s.FontSize(13.5), s.LineHeight(1.5), s.TextColor(inkMuted))
	section   = s.Of(s.FontSize(12), s.FontWeight(s.Semibold), s.LetterSpacing(0.6), s.TextColor(inkFaint))
	body      = s.Of(s.FontSize(14), s.LineHeight(1.5), s.TextColor(ink))
	mono      = s.Of(s.FontSize(12.5), s.TextColor(s.RGBA(226, 232, 255, 0.78)))
	caption   = s.Of(s.FontSize(12.5), s.LineHeight(1.5), s.TextColor(inkMuted))
	footerSty = s.Of(s.FontSize(12), s.FontWeight(s.Medium), s.LetterSpacing(0.3), s.TextColor(inkFaint))

	card = s.Of(s.Gap(14), s.Padding(18), s.Radius(18), s.Background(glass),
		s.BorderWidth(1), s.BorderColor(glassTop),
		s.Shadow(s.BoxShadow{Y: 18, Blur: 46, Color: s.RGBA(0, 0, 0, 0.34)},
			s.BoxShadow{Y: 1, Color: s.RGBA(255, 255, 255, 0.09), Inset: true}))

	dropZone = s.Of(s.Width(s.Fill), s.Height(132), s.Radius(14), s.Gap(10), s.Align(s.Center), s.Justify(s.Center),
		s.Background(s.RGBA(255, 255, 255, 0.03)), s.BorderWidth(1), s.BorderColor(s.RGBA(255, 255, 255, 0.18)),
		s.BorderStyle(s.Dashed))

	chip = s.Of(s.Padding(6, 11), s.Radius(999), s.Background(s.RGBA(255, 255, 255, 0.05)),
		s.BorderWidth(1), s.BorderColor(s.RGBA(255, 255, 255, 0.10)),
		s.FontSize(12), s.FontWeight(s.Medium), s.TextColor(s.RGBA(232, 238, 255, 0.78)))

	dot = s.Of(s.Width(7), s.Height(7), s.Radius(4), s.Background(mint),
		s.Shadow(s.BoxShadow{Blur: 12, Spread: 2, Color: s.RGBA(94, 234, 212, 0.7)}))

	segmentRow = s.Of(s.Position(s.Absolute), s.Left(20), s.Top(18), s.Width(2), s.Height(12), s.Radius(1),
		s.Background(mint))

	transcriptBox = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Radius(14), s.Padding(16, 18),
		s.Background(s.RGBA(0, 0, 0, 0.22)), s.BorderWidth(1), s.BorderColor(s.RGBA(255, 255, 255, 0.08)))
)

// paintNight is the sky: a night gradient, three aurora glows and a vignette,
// painted once into an image and shown every frame.
func paintNight(p *ui.Painter, r ui.Rect) {
	p.Fill(r, s.Hex("#05060f"), 0)
	p.FillGradient(r, ui.LinearGradient{Angle: 160, Oklab: true, Stops: []ui.GradientStop{
		{Color: s.Hex("#0a1030"), At: 0},
		{Color: s.Hex("#170b33"), At: 0.52},
		{Color: s.Hex("#04050d"), At: 1},
	}}, 0)

	glows := []struct {
		x, y, radius float32
		c            s.Color
	}{
		{0.18, 0.12, 620, s.Hex("#4f46e5")},
		{0.84, 0.22, 560, s.Hex("#a855f7")},
		{0.52, 0.96, 620, s.Hex("#0e9fb7")},
	}
	for _, g := range glows {
		p.FillRadialGradient(r, ui.RadialGradient{
			Center: ui.Point{X: g.x, Y: g.y},
			Radius: g.radius,
			Stops: []ui.GradientStop{
				{Color: g.c.Alpha(0.40), At: 0},
				{Color: g.c.Alpha(0.13), At: 0.45},
				{Color: g.c.Alpha(0), At: 1},
			},
		}, 0)
	}

	p.FillRadialGradient(r, ui.RadialGradient{
		Center: ui.Point{X: 0.5, Y: 0.5},
		Radius: float32(math.Max(float64(r.W), float64(r.H))) * 0.80,
		Stops: []ui.GradientStop{
			{Color: s.RGBA(0, 0, 0, 0), At: 0.42},
			{Color: s.RGBA(0, 0, 0, 0.58), At: 1},
		},
	}, 0)
}
