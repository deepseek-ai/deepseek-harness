using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using Brush = System.Windows.Media.Brush;
using Brushes = System.Windows.Media.Brushes;
using Color = System.Windows.Media.Color;
using HorizontalAlignment = System.Windows.HorizontalAlignment;
using Path = System.Windows.Shapes.Path;
using Point = System.Windows.Point;
using Rectangle = System.Windows.Shapes.Rectangle;
using Size = System.Windows.Size;
using VerticalAlignment = System.Windows.VerticalAlignment;

namespace DeepSeek.Cua.Animations;

/// Standalone borderless diagonal-sheen pill floating above the bottom window rim (cobalt while automating,
/// cool mist gray while paused). Driven by `HintPresence` (the running pill hides after 10 s while the border remains;
/// the paused pill stays until resumed or the border leaves); its entrance is baked into WPF keyframes aligned to
/// `border_arrival(0)` in `BorderColor.h`, so the STA thread ticks only until the entrance ends.
internal sealed class WindowHint : Canvas
{
    internal enum Variant
    {
        Full,
        Short,
        IconOnly,
    }

    /// Fixed logical-width breakpoints shared across all locales (sized with margin for the widest baseline locale).
    internal const double FullMinWidth = 360;
    internal const double ShortMinWidth = 220;
    internal const double PillHeight = 26;
    internal const double BottomGap = 14;
    internal const double LeadingPadding = 11;
    internal const double TrailingPadding = 13;
    internal const double IconSize = 11;
    internal const double PauseIconSize = 10.5;
    internal const double PointerOffsetY = 0.5;
    internal const double PointerIconOnlyOffsetX = 0.5;
    internal const double LatinTextOffsetY = -0.5;
    internal const double IconGap = 6;
    internal const double HorizontalMargin = 24;
    internal const double MinimumPillWidth = 64;
    internal const double MinimumWindowHeight = 80;
    internal const double BoxPadX = 12;
    internal const double BoxPadY = 14;
    /// Seconds until the border entrance strokes meet at the bottom center (`border_arrival(0)` in `BorderColor.h`).
    internal const double AppearDelay = 0.36725;
    /// Seconds the pill takes to rise and fade in after the strokes meet.
    internal const double EmergeDuration = 0.44;
    /// Seconds the internal cobalt surge sheen lasts, matching the border surge in `BorderColor.h`.
    internal const double SurgeDuration = 0.70;
    /// Seconds the running/paused palette transition lasts, matching `BorderLighting.PaletteTransition`.
    internal const double PaletteTransition = BorderLighting.PaletteTransition;

    internal readonly record struct Box(double X, double Y, double Width, double Height);
    internal readonly record struct State(string? Text, string? ShortText, bool Paused)
    {
        internal static readonly State Automating = new(null, null, false);
    }

    private static readonly Color RunningShadowColor = Color.FromRgb(18, 46, 118);
    private static readonly Color PausedShadowColor = Color.FromRgb(24, 30, 38);
    private static readonly Color RunningLabelShadowColor = Color.FromRgb(20, 52, 128);
    private static readonly Color PausedLabelShadowColor = Color.FromRgb(22, 26, 34);
    // Borderless 112 deg cobalt diagonal sheen echoing BorderColor.h's mid -> base -> mid sweep.
    private static readonly Brush RunningFill = Freeze(new LinearGradientBrush(
        new GradientStopCollection
        {
            new(Tint(76, 142, 242, 0.88), 0),
            new(Tint(44, 106, 220, 0.91), 0.52),
            new(Tint(70, 136, 239, 0.88), 1),
        },
        new Point(0, 0.30),
        new Point(1, 0.70)));
    // Borderless 112 deg cool mist gray diagonal sheen for the paused state.
    private static readonly Brush PausedFill = Freeze(new LinearGradientBrush(
        new GradientStopCollection
        {
            new(Tint(122, 128, 138, 0.90), 0),
            new(Tint(96, 102, 112, 0.93), 0.52),
            new(Tint(116, 122, 132, 0.90), 1),
        },
        new Point(0, 0.30),
        new Point(1, 0.70)));
    private static readonly Brush RunningSurge = Freeze(new RadialGradientBrush(
        new GradientStopCollection
        {
            new(Tint(196, 226, 255, 0.42), 0),
            new(Tint(107, 169, 250, 0.12), 0.60),
            new(Tint(107, 169, 250, 0), 0.86),
        })
    {
        Center = new Point(0.5, 1.08),
        GradientOrigin = new Point(0.5, 1.08),
        RadiusX = 0.82,
        RadiusY = 1.45,
    });
    private static readonly Brush PausedSurge = Freeze(new RadialGradientBrush(
        new GradientStopCollection
        {
            new(Tint(232, 238, 246, 0.36), 0),
            new(Tint(164, 172, 184, 0.12), 0.60),
            new(Tint(164, 172, 184, 0), 0.86),
        })
    {
        Center = new Point(0.5, 1.08),
        GradientOrigin = new Point(0.5, 1.08),
        RadiusX = 0.82,
        RadiusY = 1.45,
    });
    private static readonly Geometry PointerOutline = Freeze(Geometry.Parse(
        "M1.833,4.652 Q0,0 4.652,1.833 L27.883,10.984 Q33,13 27.945,15.167 " +
        "L21.941,17.739 Q19,19 17.739,21.941 L15.167,27.945 Q13,33 10.984,27.883 Z"));
    private static readonly Geometry PauseOutline = CreatePauseOutline();
    private static readonly Brush PointerIconFill = Freeze(new SolidColorBrush(Tint(246, 249, 255, 0.96)));
    private static readonly Brush PauseIconFill = Freeze(new SolidColorBrush(Tint(255, 255, 255, 0.96)));
    private static readonly Transform PointerIconTransform = Freeze(new MatrixTransform(
        IconSize / 30.8, 0, 0, IconSize / 30.8, -0.4 * (IconSize / 30.8), -0.4 * (IconSize / 30.8) + PointerOffsetY));
    private static readonly Transform PauseIconTransform = Freeze(new MatrixTransform(
        PauseIconSize / 12.0, 0, 0, PauseIconSize / 12.0, 0, 0));
    private static readonly IEasingFunction PaletteEase = Freeze(new SineEase { EasingMode = EasingMode.EaseInOut });

    private readonly Border pill;
    private readonly Rectangle runningBackdrop;
    private readonly Rectangle pausedBackdrop;
    private readonly Rectangle surge;
    private readonly Grid iconSlot;
    private readonly DockPanel row;
    private readonly Path pointerIcon;
    private readonly Path pauseIcon;
    private readonly TextBlock label;
    private readonly TranslateTransform labelOffset = new(0, LatinTextOffsetY);
    private readonly DropShadowEffect pillShadow;
    private readonly DropShadowEffect labelShadow;
    private readonly TranslateTransform rise = new();
    private readonly ScaleTransform scale = new(1, 1);
    private readonly List<(AnimationClock Clock, IAnimatable Target, DependencyProperty[] Properties)> entrancePlaying = [];
    private readonly List<(AnimationClock Clock, IAnimatable Target, DependencyProperty[] Properties)> palettePlaying = [];
    private double? measuredTextWidth;
    private bool shown;
    private bool? lastPaused;
    private Variant? lastVariant;

    private static T Freeze<T>(T value) where T : Freezable
    {
        value.Freeze();
        return value;
    }

    private static Geometry CreatePauseOutline()
    {
        var group = new GeometryGroup();
        group.Children.Add(new RectangleGeometry(new Rect(2.2, 1.8, 2.7, 8.4), 1.05, 1.05));
        group.Children.Add(new RectangleGeometry(new Rect(7.1, 1.8, 2.7, 8.4), 1.05, 1.05));
        group.Freeze();
        return group;
    }

    private static Color Tint(byte red, byte green, byte blue, double alpha = 1) =>
        Color.FromArgb((byte)Math.Round(255 * alpha, MidpointRounding.AwayFromZero), red, green, blue);

    private static double Smoothstep(double edge0, double edge1, double x)
    {
        var t = Math.Min(1, Math.Max(0, (x - edge0) / (edge1 - edge0)));
        return t * t * (3 - 2 * t);
    }

    private static TimeSpan Span(double seconds) =>
        TimeSpan.FromTicks((long)Math.Round(seconds * TimeSpan.TicksPerSecond));

    private static KeyTime At(double seconds) => KeyTime.FromTimeSpan(Span(seconds));

    /// Chooses the pill variant for a window of the given DIP size and corner radius, falling back to IconOnly when narrow.
    internal static Variant VariantFor(double windowWidth, double windowHeight, double radius)
    {
        var clampedRadius = Math.Max(0, Math.Min(radius, Math.Min(windowWidth, windowHeight) / 2));
        var maxWidth = Math.Floor(windowWidth - 2 * clampedRadius - HorizontalMargin);
        if (maxWidth < MinimumPillWidth) return Variant.IconOnly;
        if (windowWidth >= FullMinWidth) return Variant.Full;
        if (windowWidth >= ShortMinWidth) return Variant.Short;
        return Variant.IconOnly;
    }

    /// Pill rectangle in window DIPs, or null only when the window is below MinimumWindowHeight.
    internal static Box? Placement(double windowWidth, double windowHeight, double radius, double textWidth)
    {
        if (windowWidth < MinimumWindowHeight || windowHeight < MinimumWindowHeight)
            return null;
        var chosen = VariantFor(windowWidth, windowHeight, radius);
        double width;
        if (chosen == Variant.IconOnly)
        {
            width = PillHeight;
        }
        else
        {
            var clampedRadius = Math.Max(0, Math.Min(radius, Math.Min(windowWidth, windowHeight) / 2));
            var maxWidth = Math.Floor(windowWidth - 2 * clampedRadius - HorizontalMargin);
            var naturalWidth = Math.Ceiling(LeadingPadding + IconSize + IconGap + textWidth + TrailingPadding);
            width = Math.Min(naturalWidth, maxWidth);
        }
        var x = Math.Round((windowWidth - width) / 2, MidpointRounding.AwayFromZero);
        var y = Math.Round(windowHeight - BottomGap - PillHeight, MidpointRounding.AwayFromZero);
        return new Box(x, y, width, PillHeight);
    }

    /// Physical pixel bounds for the hint host window, padded for its drop shadow and entrance rise.
    internal static Win32.Rect HostBounds(Win32.Rect target, double displayScale, Box pillBox)
    {
        var left = target.Left + (int)Math.Round((pillBox.X - BoxPadX) * displayScale);
        var top = target.Top + (int)Math.Round((pillBox.Y - BoxPadY) * displayScale);
        var width = Math.Max(1, (int)Math.Round((pillBox.Width + 2 * BoxPadX) * displayScale));
        var height = Math.Max(1, (int)Math.Round((pillBox.Height + 2 * BoxPadY) * displayScale));
        return new Win32.Rect { Left = left, Top = top, Right = left + width, Bottom = top + height };
    }

    private static bool ContainsCjk(string text)
    {
        foreach (var ch in text)
        {
            if ((ch >= '\u3000' && ch <= '\u9FFF') || (ch >= '\uF900' && ch <= '\uFAFF') || (ch >= '\uFF00' && ch <= '\uFFEF'))
                return true;
        }
        return false;
    }

    internal WindowHint()
    {
        IsHitTestVisible = false;

        runningBackdrop = new Rectangle
        {
            IsHitTestVisible = false,
            RadiusX = PillHeight / 2,
            RadiusY = PillHeight / 2,
            Fill = RunningFill,
        };

        pausedBackdrop = new Rectangle
        {
            Opacity = 0,
            IsHitTestVisible = false,
            RadiusX = PillHeight / 2,
            RadiusY = PillHeight / 2,
            Fill = PausedFill,
        };

        surge = new Rectangle
        {
            Opacity = 0,
            IsHitTestVisible = false,
            RadiusX = PillHeight / 2,
            RadiusY = PillHeight / 2,
            Fill = RunningSurge,
        };

        // Fit the tight (0.4, 0.4, 30.8, 30.8) ink bounds into 11 x 11 dip with +0.5 dip optical Y offset.
        pointerIcon = new Path
        {
            Data = PointerOutline,
            Fill = PointerIconFill,
            Width = IconSize,
            Height = IconSize,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            RenderTransform = PointerIconTransform,
        };

        pauseIcon = new Path
        {
            Data = PauseOutline,
            Fill = PauseIconFill,
            Width = PauseIconSize,
            Height = PauseIconSize,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Opacity = 0,
            RenderTransform = PauseIconTransform,
        };

        iconSlot = new Grid
        {
            Width = IconSize,
            Height = IconSize,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, IconGap, 0),
        };
        iconSlot.Children.Add(pointerIcon);
        iconSlot.Children.Add(pauseIcon);

        labelShadow = new DropShadowEffect
        {
            Color = RunningLabelShadowColor,
            Direction = 270,
            ShadowDepth = 1,
            BlurRadius = 2,
            Opacity = 0.32,
        };

        label = new TextBlock
        {
            Text = string.Empty,
            FontSize = 12,
            FontWeight = FontWeights.Medium,
            Foreground = Brushes.White,
            TextTrimming = TextTrimming.CharacterEllipsis,
            TextWrapping = TextWrapping.NoWrap,
            VerticalAlignment = VerticalAlignment.Center,
            RenderTransform = labelOffset,
            Effect = labelShadow,
        };

        row = new DockPanel
        {
            Margin = new Thickness(LeadingPadding, 0, TrailingPadding, 0),
            VerticalAlignment = VerticalAlignment.Center,
            LastChildFill = true,
        };
        DockPanel.SetDock(iconSlot, Dock.Left);
        row.Children.Add(iconSlot);
        row.Children.Add(label);

        var body = new Grid();
        body.Children.Add(runningBackdrop);
        body.Children.Add(pausedBackdrop);
        body.Children.Add(surge);
        body.Children.Add(row);

        var transform = new TransformGroup();
        transform.Children.Add(scale);
        transform.Children.Add(rise);

        pillShadow = new DropShadowEffect
        {
            Color = RunningShadowColor,
            Direction = 270,
            ShadowDepth = 4,
            BlurRadius = 16,
            Opacity = 0.28,
        };

        pill = new Border
        {
            Height = PillHeight,
            CornerRadius = new CornerRadius(PillHeight / 2),
            BorderThickness = new Thickness(0),
            Child = body,
            RenderTransformOrigin = new Point(0.5, 0.5),
            RenderTransform = transform,
            Effect = pillShadow,
        };

        SetLeft(pill, BoxPadX);
        SetTop(pill, BoxPadY);
        Children.Add(pill);
    }

    internal double NaturalTextWidth
    {
        get
        {
            if (measuredTextWidth is { } cached) return cached;
            label.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            measuredTextWidth = Math.Ceiling(label.DesiredSize.Width);
            return measuredTextWidth.Value;
        }
    }

    internal double SetState(string? text, string? shortText, bool paused, Variant variant = Variant.Full, bool animated = false)
    {
        var resolved = variant switch
        {
            Variant.IconOnly => string.Empty,
            Variant.Short => shortText ?? string.Empty,
            _ => text ?? string.Empty,
        };
        if (resolved != label.Text)
        {
            label.Text = resolved;
            labelOffset.Y = ContainsCjk(resolved) ? 0 : LatinTextOffsetY;
            measuredTextWidth = null;
        }
        var pausedChanged = lastPaused != paused;
        var variantChanged = lastVariant != variant;
        if (pausedChanged)
        {
            lastPaused = paused;
            ApplyPalette(paused, animate: shown && animated);
        }
        if (variantChanged || pausedChanged)
        {
            lastVariant = variant;
            var iconOnly = variant == Variant.IconOnly;
            label.Visibility = iconOnly ? Visibility.Collapsed : Visibility.Visible;
            row.Margin = iconOnly ? new Thickness(0) : new Thickness(LeadingPadding, 0, TrailingPadding, 0);
            row.HorizontalAlignment = iconOnly ? HorizontalAlignment.Center : HorizontalAlignment.Stretch;
            if (iconOnly)
            {
                iconSlot.Margin = new Thickness(paused ? 0 : PointerIconOnlyOffsetX, 0, 0, 0);
            }
            else
            {
                iconSlot.Margin = new Thickness(0, 0, IconGap, 0);
            }
        }
        return variant == Variant.IconOnly ? 0 : NaturalTextWidth;
    }

    private void ApplyPalette(bool paused, bool animate)
    {
        surge.Fill = paused ? PausedSurge : RunningSurge;
        double targetRunning = paused ? 0 : 1;
        double targetPaused = paused ? 1 : 0;
        double targetPointer = paused ? 0 : 1;
        double targetPause = paused ? 1 : 0;
        var targetShadowColor = paused ? PausedShadowColor : RunningShadowColor;
        double targetShadowOpacity = paused ? 0.26 : 0.28;
        var targetLabelShadowColor = paused ? PausedLabelShadowColor : RunningLabelShadowColor;
        double targetLabelShadowOpacity = paused ? 0.34 : 0.32;

        if (!animate)
        {
            Stop(palettePlaying);
            runningBackdrop.Opacity = targetRunning;
            pausedBackdrop.Opacity = targetPaused;
            pointerIcon.Opacity = targetPointer;
            pauseIcon.Opacity = targetPause;
            pillShadow.Color = targetShadowColor;
            pillShadow.Opacity = targetShadowOpacity;
            labelShadow.Color = targetLabelShadowColor;
            labelShadow.Opacity = targetLabelShadowOpacity;
            return;
        }

        double fromRunning = runningBackdrop.Opacity;
        double fromPaused = pausedBackdrop.Opacity;
        double fromPointer = pointerIcon.Opacity;
        double fromPause = pauseIcon.Opacity;
        var fromShadowColor = pillShadow.Color;
        double fromShadowOpacity = pillShadow.Opacity;
        var fromLabelShadowColor = labelShadow.Color;
        double fromLabelShadowOpacity = labelShadow.Opacity;

        Stop(palettePlaying);
        runningBackdrop.Opacity = targetRunning;
        pausedBackdrop.Opacity = targetPaused;
        pointerIcon.Opacity = targetPointer;
        pauseIcon.Opacity = targetPause;
        pillShadow.Color = targetShadowColor;
        pillShadow.Opacity = targetShadowOpacity;
        labelShadow.Color = targetLabelShadowColor;
        labelShadow.Opacity = targetLabelShadowOpacity;

        var duration = new Duration(Span(PaletteTransition));
        Play(new DoubleAnimation(fromRunning, targetRunning, duration) { EasingFunction = PaletteEase },
            palettePlaying, runningBackdrop, OpacityProperty);
        Play(new DoubleAnimation(fromPaused, targetPaused, duration) { EasingFunction = PaletteEase },
            palettePlaying, pausedBackdrop, OpacityProperty);
        Play(new DoubleAnimation(fromPointer, targetPointer, duration) { EasingFunction = PaletteEase },
            palettePlaying, pointerIcon, OpacityProperty);
        Play(new DoubleAnimation(fromPause, targetPause, duration) { EasingFunction = PaletteEase },
            palettePlaying, pauseIcon, OpacityProperty);
        Play(new ColorAnimation(fromShadowColor, targetShadowColor, duration) { EasingFunction = PaletteEase },
            palettePlaying, pillShadow, DropShadowEffect.ColorProperty);
        Play(new DoubleAnimation(fromShadowOpacity, targetShadowOpacity, duration) { EasingFunction = PaletteEase },
            palettePlaying, pillShadow, DropShadowEffect.OpacityProperty);
        Play(new ColorAnimation(fromLabelShadowColor, targetLabelShadowColor, duration) { EasingFunction = PaletteEase },
            palettePlaying, labelShadow, DropShadowEffect.ColorProperty);
        Play(new DoubleAnimation(fromLabelShadowOpacity, targetLabelShadowOpacity, duration) { EasingFunction = PaletteEase },
            palettePlaying, labelShadow, DropShadowEffect.OpacityProperty);
    }

    internal void Layout(double pillWidth, bool animated, bool playEntrance = true)
    {
        var appearing = !shown;
        shown = true;
        Width = pillWidth + 2 * BoxPadX;
        Height = PillHeight + 2 * BoxPadY;
        pill.Width = pillWidth;
        if (!animated)
        {
            Stop(entrancePlaying);
            Stop(palettePlaying);
            pill.Opacity = 1;
            rise.Y = 0;
            scale.ScaleX = 1;
            scale.ScaleY = 1;
            surge.Opacity = 0;
        }
        else if (appearing && playEntrance)
        {
            PlayEntrance();
        }
    }

    internal void Hide()
    {
        shown = false;
        Stop(entrancePlaying);
        Stop(palettePlaying);
        pill.Opacity = 1;
        rise.Y = 0;
        scale.ScaleX = 1;
        scale.ScaleY = 1;
        surge.Opacity = 0;
    }

    private void PlayEntrance()
    {
        Stop(entrancePlaying);
        pill.Opacity = 1;
        rise.Y = 0;
        scale.ScaleX = 1;
        scale.ScaleY = 1;
        surge.Opacity = 0;

        var fade = new DoubleAnimationUsingKeyFrames();
        var moveY = new DoubleAnimationUsingKeyFrames();
        var zoom = new DoubleAnimationUsingKeyFrames();
        fade.KeyFrames.Add(new LinearDoubleKeyFrame(0, At(0)));
        moveY.KeyFrames.Add(new LinearDoubleKeyFrame(6, At(0)));
        zoom.KeyFrames.Add(new LinearDoubleKeyFrame(0.97, At(0)));

        const int steps = 24;
        for (var step = 0; step <= steps; step++)
        {
            var u = step / (double)steps;
            var eased = 1 - Math.Pow(1 - u, 3);
            var at = At(AppearDelay + u * EmergeDuration);
            fade.KeyFrames.Add(new LinearDoubleKeyFrame(eased, at));
            moveY.KeyFrames.Add(new LinearDoubleKeyFrame((1 - eased) * 6, at));
            zoom.KeyFrames.Add(new LinearDoubleKeyFrame(0.97 + 0.03 * eased, at));
        }

        Play(fade, entrancePlaying, pill, OpacityProperty);
        Play(moveY, entrancePlaying, rise, TranslateTransform.YProperty);
        Play(zoom, entrancePlaying, scale, ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty);

        var pulseAnim = new DoubleAnimationUsingKeyFrames();
        pulseAnim.KeyFrames.Add(new LinearDoubleKeyFrame(0, At(0)));
        const int surgeSteps = 32;
        for (var step = 0; step <= surgeSteps; step++)
        {
            var age = step / (double)surgeSteps;
            var pulse = Smoothstep(0, 0.16, age) * (1 - Smoothstep(0.28, 1.0, age));
            pulseAnim.KeyFrames.Add(new LinearDoubleKeyFrame(0.85 * pulse, At(AppearDelay + age * SurgeDuration)));
        }
        Play(pulseAnim, entrancePlaying, surge, OpacityProperty);
    }

    private static void Play(
        AnimationTimeline animation,
        List<(AnimationClock Clock, IAnimatable Target, DependencyProperty[] Properties)> group,
        IAnimatable target,
        params DependencyProperty[] properties)
    {
        animation.FillBehavior = FillBehavior.Stop;
        var clock = animation.CreateClock();
        foreach (var property in properties)
            target.ApplyAnimationClock(property, clock);
        var entry = (clock, target, properties);
        group.Add(entry);
        clock.Completed += (_, _) => group.Remove(entry);
    }

    private static void Stop(List<(AnimationClock Clock, IAnimatable Target, DependencyProperty[] Properties)> group)
    {
        foreach (var entry in group.ToArray())
        {
            entry.Clock.Controller.Remove();
            foreach (var property in entry.Properties)
                entry.Target.ApplyAnimationClock(property, null);
            group.Remove(entry);
        }
    }
}
