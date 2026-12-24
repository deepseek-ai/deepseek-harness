// The animator's checks: pointer motion, instruction parsing and the phases of a drawing on any machine. In a desktop
// session with a GPU, --gpu-border checks the border pixels and --overlays the overlay windows of a built animator.
if (args is ["--gpu-border", var output])
{
    GpuBorderChecks.Run(output);
    return;
}
if (args is ["--overlays", var animator])
{
    OverlayChecks.Run(animator);
    return;
}

var checks = 0;
void Check(bool condition, string message)
{
    if (!condition) throw new Exception(message);
    checks++;
}

PointerChecks.Run(Check);
InstructionChecks.Run(Check);
PresenceChecks.Run(Check);
ShaderCacheChecks.Run(Check);
HintChecks.Run(Check);
Console.WriteLine($"{checks} animator checks passed");
