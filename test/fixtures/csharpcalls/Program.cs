using System;
using System.Linq;
using Shop.Models;
using Shop.Services;
using Json = Newtonsoft.Json.JsonConvert;

namespace Shop.App
{
    public class Base { public void Hello() { } }

    public class Checkout : Base
    {
        private readonly IRepo _repo;
        private Order current = new Order();
        public Checkout(IRepo repo) : base() { _repo = repo; }

        public void Run(Order o, string[] names)
        {
            var a = new Order(1);
            Order b = new();
            a.Total();
            b.Refund();
            o.Total();
            _repo.Save(a);
            this._repo.Save(b);
            current.Total();
            Order.Make(2);
            Models.Order.Make(3);
            Shop.Models.Order.Make(4);
            Tax.Vat(1m);
            Helper();
            this.Helper();
            base.Hello();
            Console.WriteLine("x");
            string.Join(",", names);
            names.Select(n => n.Trim()).ToList();
            Json.SerializeObject(a);
            nameof(Run);
            var t = typeof(Order);
            int Local() => 1;
            Local();
            Func<int> f = () => 1;
            f();
            ((Order)o).Total();
            new Order(5).Total();
            o?.Total();
            o!.Total();
            System.IO.File.ReadAllText("x");
            Inner.Go();
            Outer();
            var big = new Big();
            big.A();
            big.B();
            Unknown.Thing();
            var unknown = Make();
            unknown.Go();
        }

        private void Helper() { }
        private static void Outer() { }
        private Order Make() => new Order();

        public class Inner { public static void Go() { Outer(); } }
    }
}
