using System;
using static Shop.Services.Tax;

namespace Shop.Services
{
    public class Billing : IDisposable
    {
        public decimal Pay() => Vat(2m) + Helper();
        private static decimal Helper() => 1m;
        public int Count() => Order.Make(1).Id + (File.Exists("x") ? 1 : 0);
        public void Dispose() { }
    }
}
