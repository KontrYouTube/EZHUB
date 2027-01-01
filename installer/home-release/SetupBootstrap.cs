using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Windows.Forms;
using System.Collections.Generic;
internal static class Setup {
  private const string PayloadHash = "PAYLOAD_SHA256";
  private static readonly HashSet<string> Allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "ClubShell.msi","manifest.json","baseline-manifest.json","baseline-manifest.sig","Install.ps1","Emergency-Recovery.ps1","README-RU.md","Recovery.cmd","Start.cmd","WizardUI.ps1","WizardPin.ps1"
  };
  [STAThread] static int Main(string[] args) {
    try {
      bool verify = args.Length == 1 && args[0] == "--verify";
      if(args.Length != 0 && !verify) throw new InvalidOperationException("Неизвестный параметр запуска.");
      if(verify) { VerifyPayload(null); return 0; }
      if(!Environment.Is64BitOperatingSystem) throw new InvalidOperationException("Требуется 64-битная Windows 10/11.");
      if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator)) {
        var elevated=new ProcessStartInfo(Assembly.GetExecutingAssembly().Location) { Verb="runas",UseShellExecute=true };
        using(var child=Process.Start(elevated)){ if(child==null)throw new InvalidOperationException("Не удалось открыть установщик.");child.WaitForExit();return child.ExitCode; }
      }
      string parent=Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
      if((File.GetAttributes(parent)&FileAttributes.ReparsePoint)!=0)throw new InvalidOperationException("Папка ProgramData перенаправлена.");
      string directory=Path.Combine(parent,"EZHUB-Wizard-"+Guid.NewGuid().ToString("N"));
      var acl=new DirectorySecurity();acl.SetAccessRuleProtection(true,false);
      foreach(string sid in new[]{"S-1-5-18","S-1-5-32-544"}) acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid),FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
      Directory.CreateDirectory(directory,acl);
      if((File.GetAttributes(directory)&FileAttributes.ReparsePoint)!=0)throw new InvalidOperationException("Небезопасная папка установки.");
      var actual=Directory.GetAccessControl(directory);
      if(!actual.AreAccessRulesProtected||actual.GetAccessRules(true,true,typeof(SecurityIdentifier)).Count!=2)throw new InvalidOperationException("Не удалось защитить папку установки.");
      VerifyPayload(directory);
      string ps=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"System32","WindowsPowerShell","v1.0","powershell.exe");
      var run=new ProcessStartInfo(ps,"-NoProfile -STA -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File \""+Path.Combine(directory,"Install.ps1")+"\" -Graphical") {UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=directory};
      using(var child=Process.Start(run)){if(child==null)throw new InvalidOperationException("Не удалось запустить мастер.");child.WaitForExit();return child.ExitCode;}
    } catch(Exception ex){if(args.Length==1&&args[0]=="--verify")return 1; MessageBox.Show(ex.Message,"EZHUB — установка",MessageBoxButtons.OK,MessageBoxIcon.Error);return 1;}
  }
  static void VerifyPayload(string output) {
    using(Stream resource=Assembly.GetExecutingAssembly().GetManifestResourceStream("ezhub.payload")) {
      if(resource==null) throw new InvalidDataException("Нет файлов установки.");
      string hash;using(var sha=SHA256.Create()){hash=BitConverter.ToString(sha.ComputeHash(resource)).Replace("-","");}
      if(!String.Equals(hash,PayloadHash,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("Файл установщика повреждён.");
      resource.Position=0;
      using(var zip=new ZipArchive(resource,ZipArchiveMode.Read,true)){
        var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var entry in zip.Entries) {
          if(entry.FullName!=entry.Name||!Allowed.Contains(entry.Name)||!seen.Add(entry.Name)||entry.Length<1||entry.Length>150*1024*1024)throw new InvalidDataException("Неверный состав установщика.");
          if(output!=null){using(var input=entry.Open())using(var file=new FileStream(Path.Combine(output,entry.Name),FileMode.CreateNew,FileAccess.Write,FileShare.None)){input.CopyTo(file);}}
        }
        if(!seen.SetEquals(Allowed))throw new InvalidDataException("Отсутствуют файлы установки.");
      }
    }
  }
}
